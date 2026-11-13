import assert from "node:assert/strict";
import { extractRecords } from "../src/extract.pure.ts";
import type { Graph, UsesEdge } from "../src/graph.pure.ts";
import type { Index } from "../src/types.ts";

export interface SymbolCase {
  name: string;
  files: Record<string, string>;
  expected: readonly (readonly [string, string, boolean])[];
  unindexed?: string[];
  absentSymbols?: string[];
  symbols?: string[];
}

export const B = "export function g() {}\n";
export const CACHE_FILES = {
  "src/a.ts": 'import { g } from "./b.ts";\nexport function f() { g(); }\n',
  "src/b.ts": B,
};
export const REFERENCE_REGRESSION = {
  "src/a.ts": 'import { g } from "./index.ts";\n/**\n * owns: [[x-symbol-shared]]\n */\nexport function f() { g(); }\n',
  "src/index.ts": 'export { g } from "./b.ts";\n',
  "src/b.ts": '/**\n * owns: [[x-symbol-shared]]\n */\nexport function g() {}\n',
};
export const SYMBOL_DETERMINISM = {
  "src/a.ts": 'import { g } from "./b.ts"; import { h } from "./c.ts";\nexport function f() { g(); h(); }\nexport function p() { f(); }\n',
  "src/b.ts": "export function g() {}\n",
  "src/c.ts": "export function h() {}\n",
};
// Import lines remain the same: their line metadata is part of graph JSON.
export const REORDERED_SYMBOL_DETERMINISM = {
  "src/c.ts": SYMBOL_DETERMINISM["src/c.ts"],
  "src/b.ts": SYMBOL_DETERMINISM["src/b.ts"],
  "src/a.ts": 'import { h } from "./c.ts"; import { g } from "./b.ts";\nexport function p() { f(); }\nexport function f() { h(); g(); }\n',
};
const edge = (from = "src/a.ts#f", to = "src/b.ts#g", typeOnly = false) => [from, to, typeOnly] as const;
const local = (name: string, source: string, expected: SymbolCase["expected"] = [], b = B): SymbolCase => ({ name, files: { "src/a.ts": `import { g } from "./b.ts";\n${source}\n`, "src/b.ts": b }, expected });
const via = (name: string, barrel: string, binding = "g", call = binding): SymbolCase => ({ name, files: {
  "src/a.ts": `import { ${binding} } from "./index.ts";\nexport function f() { ${call}(); }\n`,
  "src/index.ts": barrel, "src/b.ts": B,
}, expected: [edge()] });

/** Sources and expected edges are derived from G64–G101, never from implementation output. */
export const SYMBOL_CASES: SymbolCase[] = [
  local("G62 G64 named import and repeated calls deduplicate", "export function f() { g(); g(); }", [edge()]),
  { name: "G62 G64 aliases of one export deduplicate", files: { "src/a.ts": 'import { g as h, g as j } from "./b.ts";\nexport function f() { h(); j(); }\n', "src/b.ts": B }, expected: [edge()] },
  ...[
    ["named function", "export default function g() {}", "g"],
    ["named class", "export default class G {}", "G"],
    ["export default identifier", "function g() {}\nexport default g;", "g"],
    ["export as default", "function g() {}\nexport { g as default };", "g"],
  ].map(([name, b, target]) => ({ name: `G65 default ${name}`, files: { "src/a.ts": 'import x from "./b.ts";\nexport function f() { x(); }\n', "src/b.ts": b! }, expected: [edge("src/a.ts#f", `src/b.ts#${target}`)] })),
  { name: "G66 namespace value, type and JSX members", files: {
    "src/a.tsx": 'import * as ns from "./b.ts";\nexport function f() { ns.g(); let x: ns.T; return <ns.Comp />; }\n',
    "src/b.ts": B + "export interface T {}\nexport function Comp() {}\n",
  }, expected: [edge("src/a.tsx#f", "src/b.ts#g"), edge("src/a.tsx#f", "src/b.ts#T", true), edge("src/a.tsx#f", "src/b.ts#Comp")] },
  ...['ns["g"]();', "use(ns);"].map((body) => ({ name: `G66 namespace nonmember ${body}`, files: { "src/a.ts": `import * as ns from "./b.ts";\nexport function f() { ${body} }\n`, "src/b.ts": B }, expected: [] })),
  { name: "G67 JSX tags and attribute keys are not value references", files: { "src/a.tsx": 'import { Comp, div, g } from "./b.tsx";\nexport function f() { return <><div /><Comp g={1} /></>; }\n', "src/b.tsx": "export function Comp() {}\nexport function div() {}\n" + B }, expected: [edge("src/a.tsx#f", "src/b.tsx#Comp")] },
  { name: "G67 JSX attribute values are references", files: { "src/a.tsx": 'import { Comp, g } from "./b.tsx";\nexport function f() { return <Comp x={g} />; }\n', "src/b.tsx": "export function Comp() {}\n" + B }, expected: [edge("src/a.tsx#f", "src/b.tsx#Comp"), edge("src/a.tsx#f", "src/b.tsx#g")] },
  { name: "G68 mixed default and named bindings", files: { "src/a.ts": 'import x, { g } from "./b.ts";\nexport function f() { x(); g(); }\n', "src/b.ts": "export default function d() {}\n" + B }, expected: [edge("src/a.ts#f", "src/b.ts#d"), edge()] },
  { name: "G69 package imports have no symbol target", files: { "src/a.ts": 'import { readFileSync } from "node:fs";\nexport function f() { return readFileSync("x"); }\n' }, expected: [], symbols: ["src/a.ts#f"] },
  ...["./data.json", "./b"].map((specifier) => ({ name: `G70 unindexed import ${specifier}`, files: { "src/a.ts": `import { g } from "${specifier}";\nexport function f() { g(); }\n`, "src/b.ts": B, "src/data.json": "{}\n" }, expected: [] })),
  { name: "G70 copied-app imports have no symbol edge", files: { "src/a.ts": 'import { g } from "../copy/b.ts";\nexport function f() { g(); }\n', "copy/b.ts": B, "copy/package.json": '{"memod":{"copyOf":"../original"}}\n' }, expected: [], unindexed: ["copy/b.ts"], absentSymbols: ["copy/b.ts#g"] },
  ...['import("./b.ts").then(x => x.g());', 'require("./b.ts").g();'].map((body) => ({ name: `G71 runtime module load ${body}`, files: { "src/a.ts": `export function f() { ${body} }\n`, "src/b.ts": B }, expected: [] })),
  via("G72 named re-export", 'export { g } from "./b.ts";\n'),
  via("G72 renamed re-export", 'export { g as h } from "./b.ts";\n', "h"),
  via("G73 star re-export", 'export * from "./b.ts";\n'),
  ...['export * from "./mid.ts";', 'export { g } from "./mid.ts";'].map((barrel) => ({ name: `G73 three-hop chain ${barrel}`, files: { ...via("", barrel).files, "src/mid.ts": 'export { g } from "./b.ts";\n' }, expected: [edge()] })),
  via("G74 imported binding exported by name", 'import { g } from "./b.ts";\nexport { g };\n'),
  { name: "G74 imported binding exported as default", files: { "src/a.ts": 'import x from "./index.ts";\nexport function f() { x(); }\n', "src/index.ts": 'import { g } from "./b.ts";\nexport default g;\n', "src/b.ts": B }, expected: [edge()] },
  { ...via("G75 named export overrides star", 'export * from "./b.ts";\nexport function g() {}\n'), expected: [edge("src/a.ts#f", "src/index.ts#g")] },
  { ...via("G76 ambiguous stars", 'export * from "./b.ts";\nexport * from "./c.ts";\n'), files: { ...via("", 'export * from "./b.ts";\nexport * from "./c.ts";\n').files, "src/c.ts": B }, expected: [] },
  { ...via("G76 two stars reach the same symbol", 'export * from "./left.ts";\nexport * from "./right.ts";\n'), files: { ...via("", 'export * from "./left.ts";\nexport * from "./right.ts";\n').files, "src/left.ts": 'export * from "./b.ts";\n', "src/right.ts": 'export { g } from "./b.ts";\n' } },
  { name: "G77 default never passes star", files: { "src/a.ts": 'import x from "./index.ts";\nexport function f() { x(); }\n', "src/index.ts": 'export * from "./b.ts";\n', "src/b.ts": "export default function g() {}\n" }, expected: [] },
  ...["*", "{ g }"].map((form) => ({ name: `G78 closed ${form} re-export cycle`, files: { "src/a.ts": 'import { g } from "./x.ts";\nexport function f() { g(); }\n', "src/x.ts": `export ${form} from "./y.ts";\n`, "src/y.ts": `export ${form} from "./x.ts";\n` }, expected: [] })),
  { name: "G78 re-export cycle with a route to a declaration", files: { "src/a.ts": 'import { g } from "./x.ts";\nexport function f() { g(); }\n', "src/x.ts": 'export * from "./y.ts";\n', "src/y.ts": 'export * from "./x.ts";\nexport * from "./b.ts";\n', "src/b.ts": B }, expected: [edge()] },
  { name: "G79 namespace re-export is not a symbol target", files: { "src/a.ts": 'import { ns } from "./index.ts";\nexport function f() { ns.g(); }\n', "src/index.ts": 'export * as ns from "./b.ts";\n', "src/b.ts": B }, expected: [] },
  ...["export function f(g) { g(); }", "export function f({ g }) { g(); }", "export function f(g = 1) { g(); }", "export const f = (g) => g();"].map((source) => local(`G80 parameter ${source}`, source)),
  ...["const g = 1; g;", "let g = 1; g;", "class g {} g;", "function g() {} g();"].flatMap((body) => [
    local(`G81 block binding ${body}`, `export function f() { { ${body} } }`),
    local(`G81 use outside block ${body}`, `export function f() { { ${body} } g(); }`, [edge()]),
  ]),
  local("G81 var hoists across blocks and earlier uses", "export function f() { g(); { var g; } }"),
  local("G81 var in a nested function does not shadow the enclosing function", "export function f() { function inner() { var g; } g(); }", [edge()]),
  local("G82 catch parameter", "export function f() { try {} catch (g) { g; } }"),
  local("G82 use outside catch", "export function f() { try {} catch (g) { g; } g(); }", [edge()]),
  ...["for (const g of xs) g;", "for (let g = 0; g < 1; g++) g;", "for (const g in o) g;"].flatMap((loop) => [
    local(`G83 loop binding ${loop}`, `export function f() { ${loop} }`),
    local(`G83 use outside loop ${loop}`, `export function f() { ${loop} g(); }`, [edge()]),
  ]),
  local("G84 nested function parameter", "export function f() { function inner(g) { g(); } }"),
  local("G84 nested function name", "export function f() { function g() {} g(); }"),
  local("G84 imported use after nested parameter scope", "export function f() { function inner(g) { g(); } g(); }", [edge()]),
  local("G85 method parameter", "export class C { m(g) { g(); } }"),
  local("G85 field name does not shadow import", "export class C { g = 1; m() { return g; } }", [edge("src/a.ts#C")]),
  local("G85 method name does not shadow import", "export class C { g() {} m() { return g; } }", [edge("src/a.ts#C")]),
  ...["return { g: 1 };", "return x.g;", "let x: { g: string };", "g: for (;;) break g;"].map((body) => local(`G86 nonreference ${body}`, `export function f() { ${body} }`)),
  local("G86 enum member is not a reference", "export enum E { g }"),
  local("G86 shorthand is a reference", "export function f() { return { g }; }", [edge()]),
  local("G87 generic type parameter", "export function f<g>(x: g) {}"),
  { name: "G87 type parameter leaves value space visible", files: { "src/a.ts": 'import { T } from "./b.ts";\nexport function f<T>() { T(); }\n', "src/b.ts": "export function T() {}\n" }, expected: [edge("src/a.ts#f", "src/b.ts#T")] },
  { name: "G87 value parameter leaves type space visible", files: { "src/a.ts": 'import { type T } from "./b.ts";\nexport function f(T: number): T { return T; }\n', "src/b.ts": "export interface T {}\n" }, expected: [edge("src/a.ts#f", "src/b.ts#T", true)] },
  local("G88 infer binding", "export type F<X> = X extends Array<infer g> ? g : never;", [], "export interface g {}\n"),
  local("G88 mapped-type binding", "export type M = { [g in K]: g };", [], "export interface g {}\n"),
  { name: "G89 self-reference gives no self-edge", files: { "src/b.ts": "export function g() { g(); }\n" }, expected: [] },
  { name: "G90 same-file mutual uses", files: { "src/a.ts": "export function p() { q(); }\nexport function q() { p(); }\n" }, expected: [edge("src/a.ts#p", "src/a.ts#q"), edge("src/a.ts#q", "src/a.ts#p")] },
  { name: "G91 cross-file mutual uses", files: { "src/a.ts": 'import { g } from "./b.ts";\nexport function f() { g(); }\n', "src/b.ts": 'import { f } from "./a.ts";\nexport function g() { f(); }\n' }, expected: [edge(), edge("src/b.ts#g", "src/a.ts#f")] },
  ...["import type { T }", "import { type T }"].map((binding) => ({ name: `G92 ${binding}`, files: { "src/a.ts": `${binding} from "./b.ts";\nexport function f(x: T) {}\n`, "src/b.ts": "export interface T {}\n" }, expected: [edge("src/a.ts#f", "src/b.ts#T", true)] })),
  ...[
    ["annotation", "export function f() { let x: G; }", "G", true],
    ["type query", "export function f() { let x: typeof g; }", "g", true],
    ["assertion", "export function f() { return x as G; }", "G", true],
    ["implements", "export class C implements G {}", "G", true],
    ["call overrides type use", "export function f() { let x: typeof g; g(); }", "g", false],
    ["new overrides type use", "export function f() { let x: G; new G(); }", "G", false],
    ["extends", "export class C extends G {}", "G", false],
  ].map(([name, source, target, typeOnly]) => ({ name: `G92 value import ${name}`, files: { "src/a.ts": `import { G, g } from "./b.ts";\n${source}\n`, "src/b.ts": "export class G {}\n" + B }, expected: [edge(`src/a.ts#${String(source).includes("class C") ? "C" : "f"}`, `src/b.ts#${target}`, typeOnly as boolean)] })),
  { name: "G93 own declaration annotation and initializer", files: { "src/a.ts": 'import { T, g } from "./b.ts";\nexport const f: T = g;\n', "src/b.ts": "export interface T {}\n" + B }, expected: [edge("src/a.ts#f", "src/b.ts#T", true), edge()] },
  local("G94 top-level declaration overrides import", "function g() {}\nexport function f() { g(); }", [edge("src/a.ts#f", "src/a.ts#g")]),
  { name: "G95 every top-level declaration kind can be a local target", files: { "src/a.ts": "export function f() { let c: C; let i: I; let t: T; E; v; h(); }\nclass C {}\ninterface I {}\ntype T = number;\nenum E { One }\nconst v = 1;\nfunction h() {}\n" }, expected: [edge("src/a.ts#f", "src/a.ts#C", true), edge("src/a.ts#f", "src/a.ts#I", true), edge("src/a.ts#f", "src/a.ts#T", true), edge("src/a.ts#f", "src/a.ts#E"), edge("src/a.ts#f", "src/a.ts#v"), edge("src/a.ts#f", "src/a.ts#h")] },
  local("G96 multiple declarators belong to separate symbols", "export const p = g, q = 1;", [edge("src/a.ts#p")]),
  { ...local("G97 destructured declarations and their initializers have no symbol edges", "export const { g2 } = { g2: g };\nexport function f() { return g2; }"), symbols: ["src/a.ts#f", "src/b.ts#g"] },
  ...["3 + g", "() => g()", "class { m() { g(); } }"].map((expression) => ({ name: `G98 default expression ${expression}`, files: { "src/a.ts": 'import x from "./index.ts";\nexport function f() { x(); }\n', "src/index.ts": `import { g } from "./b.ts";\nexport default ${expression};\n`, "src/b.ts": B }, expected: [], symbols: ["src/a.ts#f", "src/b.ts#g"] })),
  local("G99 code outside every symbol gives no uses edge", "g();\nif (g) g();\nexport function f() {}"),
  { name: "G100 calls on a value do not name methods", files: { "src/a.ts": 'import { Client, send } from "./b.ts";\nexport function f() { const c = new Client(); c.send(); }\n', "src/b.ts": "export class Client { send() {} }\nexport function send() {}\n" }, expected: [edge("src/a.ts#f", "src/b.ts#Client")], symbols: ["src/a.ts#f", "src/b.ts#Client", "src/b.ts#send"] },
  { ...local("G101 method use belongs to its class", "export class C { m() { g(); } }", [edge("src/a.ts#C")]), symbols: ["src/a.ts#C", "src/b.ts#g"] },
];

/** Build only the indexed TS/JS records explicitly named by a case. */
export function sourceIndex(files: Record<string, string>, unindexed: readonly string[] = []): Index {
  const records = Object.entries(files).filter(([name]) => /\.(?:[cm]?[jt]sx?)$/.test(name) && !unindexed.includes(name)).map(([name, source]) => extractRecords(name, source));
  return { files: records.map((r) => r.file), symbols: records.flatMap((r) => r.symbols.filter((s) => !s.member)), members: records.flatMap((r) => r.symbols.filter((s) => s.member)), problems: records.flatMap((r) => r.problems) };
}

export function assertUses(g: Graph, expected: SymbolCase["expected"]): void {
  const actual = g.edges.filter((e): e is UsesEdge => e.kind === "uses");
  const wanted = expected.map(([from, to, typeOnly]) => ({ kind: "uses", from: `symbol:${from}`, to: `symbol:${to}`, typeOnly })).sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0);
  assert.deepEqual(actual, wanted);
  const symbols = new Set(g.nodes.filter((n) => n.kind === "symbol").map((n) => n.id));
  for (const e of actual) {
    assert.deepEqual(Object.keys(e).sort(), ["from", "kind", "to", "typeOnly"]);
    assert.ok(symbols.has(e.from) && symbols.has(e.to), JSON.stringify(e));
  }
}

export function assertCase(g: Graph, c: SymbolCase): void {
  assertUses(g, c.expected);
  if (c.symbols !== undefined) assert.deepEqual(g.nodes.filter((n) => n.kind === "symbol").map((n) => n.name), [...c.symbols].sort());
  for (const id of c.absentSymbols ?? []) assert.equal(g.nodes.some((n) => n.id === `symbol:${id}`), false, id);
}

/** G111 preserves every field except the declaration's two source coordinates. */
export function withoutSymbolRanges(g: Graph) {
  return { ...g, nodes: g.nodes.map((n) => {
    if (n.kind !== "symbol") return n;
    const { line, endLine, ...node } = n;
    return node;
  }) };
}

export function assertMovedDeclarations(first: Graph, second: Graph): void {
  assert.deepEqual(withoutSymbolRanges(second), withoutSymbolRanges(first));
  for (const [name, before, after] of [["src/a.ts#f", 2, 3], ["src/a.ts#p", 3, 2]] as const) {
    for (const [g, line] of [[first, before], [second, after]] as const) {
      const n = g.nodes.find((n) => n.kind === "symbol" && n.name === name);
      assert.ok(n?.kind === "symbol", name);
      assert.deepEqual([n.line, n.endLine], [line, line], name);
    }
  }
}
