import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSync } from "oxc-parser";
import { codeGraph, dependents, findSymbol, importPath, symbolResolver, symbolUsers } from "../src/graph.pure.ts";
import { statementNames, symbolRefs } from "../src/symbol-refs.pure.ts";
import type { ModuleScope } from "../src/symbol-refs.pure.ts";
import type { ExportRecord, FileRecord, Index, SymbolRecord } from "../src/types.ts";
import { assertCase, assertMovedDeclarations, assertUses, CACHE_FILES, REORDERED_SYMBOL_DETERMINISM, sourceIndex, SYMBOL_CASES, SYMBOL_DETERMINISM } from "./symbol-graph-support.ts";

describe("symbol extraction and graph edges from the failure list", () => {
  for (const c of SYMBOL_CASES) it(c.name, () => assertCase(codeGraph(sourceIndex(c.files, c.unindexed)), c));

  it("G61: every language's indexed symbols get unique exact nodes, including duplicate declarations", () => {
    const symbols: SymbolRecord[] = ["a.ts", "a.js", "a.rs", "a.swift", "a.kt", "a.ex", "a.zig"].map((file) => ({ id: `${file}#parse`, file, symbol: "parse", line: 1, endLine: 1, exported: true, tags: [] }));
    const g = codeGraph({ files: symbols.map((s) => ({ file: s.file, header: undefined, imports: [] })), symbols: [...symbols, symbols[0]!, { ...symbols[0]!, line: 9, endLine: 11 }], members: [], problems: [] });
    assert.deepEqual(g.nodes.filter((n) => n.kind === "symbol"), symbols.map((s) => ({ id: `symbol:${s.id}`, kind: "symbol", name: s.id, line: s.file === "a.ts" ? 9 : 1, endLine: s.file === "a.ts" ? 11 : 1 })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const duplicate = codeGraph(sourceIndex({ "a.ts": "function h() {}\nfunction h() {}\nvar x; var x;\n" }));
    assert.deepEqual(duplicate.nodes.filter((n) => n.kind === "symbol"), [{ id: "symbol:a.ts#h", kind: "symbol", name: "a.ts#h", line: 2, endLine: 2 }, { id: "symbol:a.ts#x", kind: "symbol", name: "a.ts#x", line: 3, endLine: 3 }]);
  });

  it("G62 G63: exact edge keys, valid endpoints, merged flags and imports/owns/uses order", () => {
    const i = sourceIndex({
      "a.ts": 'import { g, type T } from "./b.ts";\n/** owns: [[x-symbol-f]] */\nexport function f(x: T) { g(); }\n',
      "b.ts": "export function g() {}\nexport interface T {}\n",
    });
    const f = i.symbols.find((s) => s.symbol === "f")!;
    const g = codeGraph({ ...i, symbols: i.symbols.map((s) => s === f ? { ...s, refs: [...s.refs!, { name: "g", specifier: "./b.ts", typeOnly: true }] } : s) });
    assertUses(g, [["a.ts#f", "b.ts#T", true], ["a.ts#f", "b.ts#g", false]]);
    assert.deepEqual(g.edges.map((e) => [e.kind, e.from, e.to]), [
      ["imports", "file:a.ts", "file:b.ts"], ["owns", "file:a.ts", "topic:x-symbol-f"],
      ["uses", "symbol:a.ts#f", "symbol:b.ts#T"], ["uses", "symbol:a.ts#f", "symbol:b.ts#g"],
    ]);
  });

  it("G111: moved declarations change only ranges; graph identity and symbol users stay fixed", () => {
    const first = codeGraph(sourceIndex(SYMBOL_DETERMINISM));
    const second = codeGraph(sourceIndex(REORDERED_SYMBOL_DETERMINISM));
    assertMovedDeclarations(first, second);
    assert.deepEqual(symbolUsers(second, "src/b.ts#g"), symbolUsers(first, "src/b.ts#g"));
  });

  it("G115: parser recovery supplies symbol nodes and refs without a graph crash", () => {
    for (const source of ["export function bad( { g(", 'import { g } from "./b.ts";\nexport function f() { g(); }\nexport function bad( { g(']) {
      const i = sourceIndex({ "src/a.ts": source, "src/b.ts": "export function g() {}\n" });
      assert.ok(i.problems.some((p) => p.rule === "parse-error"));
      const g = codeGraph(i);
      assert.deepEqual(g.nodes.filter((n) => n.kind === "symbol").map((n) => n.name), [...new Set(i.symbols.map((s) => s.id))].sort());
      const recoveredUses = i.symbols.filter((s) => s.file === "src/a.ts" && s.refs?.some((r) => r.name === "g" && r.specifier === "./b.ts"));
      assertUses(g, recoveredUses.map((s) => [s.id, "src/b.ts#g", false]));
    }
  });
});

describe("scope-walk public units", () => {
  const module: ModuleScope = { values: new Set(), types: new Set(), imports: new Map([
    ["g", { specifier: "./b.ts", imported: "g", typeOnly: false }],
    ["T", { specifier: "./b.ts", imported: "T", typeOnly: true }],
    ["ns", { specifier: "./b.ts", imported: "*", typeOnly: false }],
  ]) };
  const refs = (source: string, scope = module) => symbolRefs(parseSync("a.tsx", source).program.body, scope);

  it("G64 G66 G67 G92: named and namespace references are sorted, deduplicated and classified", () => {
    assert.deepEqual(refs("function f(x: ns.T) { ns.g(); g(); return <ns.Comp value={g} />; }"), [
      { name: "Comp", specifier: "./b.ts", typeOnly: false },
      { name: "T", specifier: "./b.ts", typeOnly: true },
      { name: "g", specifier: "./b.ts", typeOnly: false },
    ]);
  });

  it("G80 G81 G82 G83 G84: local scope bindings hide imports but end at their scope", () => {
    for (const source of ["function f(g) { g(); }", "function f() { g(); { var g; } }", "function f() { try {} catch (g) { g; } }", "function f() { for (const g of xs) g; }", "function f() { function inner(g) { g(); } }"]) assert.deepEqual(refs(source), [], source);
    assert.deepEqual(refs("function f() { { const g = 1; g; } g(); }"), [{ name: "g", specifier: "./b.ts", typeOnly: false }]);
  });

  it("G87 G88: type binders and value binders occupy separate spaces", () => {
    assert.deepEqual(refs("function f<g>(x: g) {}"), []);
    assert.deepEqual(refs("function f<g>() { g(); }"), [{ name: "g", specifier: "./b.ts", typeOnly: false }]);
    assert.deepEqual(refs("function f(T: number): T { return T; }"), [{ name: "T", specifier: "./b.ts", typeOnly: true }]);
    for (const source of ["type F<X> = X extends Array<infer g> ? g : never;", "type M = { [g in K]: g };"]) assert.deepEqual(refs(source), []);
  });

  it("G94: a top-level local wins over an import without consulting another file", () => {
    assert.deepEqual(refs("function f() { g(); }", { ...module, values: new Set(["g"]) }), [{ name: "g", typeOnly: false }]);
  });

  it("G80 G81 G95: statementNames reports destructured, exported and type-space bindings", () => {
    for (const [source, values, types] of [
      ["const { a, nested: [b], ...rest } = obj;", ["a", "b", "rest"], []],
      ["export var x, y;", ["x", "y"], []],
      ["export function f() {}", ["f"], []],
      ["class C {}", ["C"], ["C"]],
      ["interface I {}", [], ["I"]],
      ["type T = number;", [], ["T"]],
      ["enum E { A }", ["E"], ["E"]],
    ] as const) {
      const result = statementNames(parseSync("a.ts", source).program.body[0]!);
      assert.deepEqual([...result.values].sort(), [...values].sort(), source);
      assert.deepEqual([...result.types].sort(), [...types].sort(), source);
    }
  });
});

describe("symbol resolver with records supplied independently of the extractor", () => {
  const file = (name: string, exports: ExportRecord[], imports: string[] = []): FileRecord => ({ file: name, header: undefined, imports: imports.map((specifier) => ({ specifier, line: 1, typeOnly: false })), exports });
  const symbol = (file: string, name: string): SymbolRecord => ({ id: `${file}#${name}`, file, symbol: name, exported: true, line: 1, tags: [], refs: [] });

  it("G72 G73 G74: follows every re-export hop to the declaring symbol", () => {
    const i: Index = { files: [file("a.ts", [], ["./index.ts"]), file("index.ts", [{ name: "h", specifier: "./mid.ts", imported: "g" }]), file("mid.ts", [{ name: "*", specifier: "./b.ts", imported: "*" }]), file("b.ts", [{ name: "g", local: "g" }])], symbols: [symbol("b.ts", "g")], members: [], problems: [] };
    assert.equal(symbolResolver(i)("a.ts", { name: "h", specifier: "./index.ts", typeOnly: false }), "b.ts#g");
    assert.equal(symbolResolver(i)("b.ts", { name: "g", typeOnly: false }), "b.ts#g");
  });

  it("G69 G70 G77 G79 G98: unresolved, package, namespace and anonymous-default targets give none", () => {
    const i: Index = { files: [file("a.ts", [], ["./index.ts", "./missing.ts", "node:fs"]), file("index.ts", [{ name: "*", specifier: "./b.ts", imported: "*" }, { name: "ns", specifier: "./b.ts", imported: "*" }]), file("b.ts", [{ name: "default", local: "g" }])], symbols: [symbol("b.ts", "g")], members: [], problems: [] };
    const resolve = symbolResolver(i);
    for (const [specifier, name] of [["./index.ts", "default"], ["./index.ts", "ns"], ["./missing.ts", "g"], ["node:fs", "g"]]) assert.equal(resolve("a.ts", { name: name!, specifier, typeOnly: false }), undefined);
  });

  it("G89 G90 G91 G102 G103 G109: symbol walks are shortest, sorted and isolated from file imports", () => {
    const i = sourceIndex({ ...CACHE_FILES, "src/c.ts": 'import { f } from "./a.ts";\nexport function k() { f(); }\nexport function j() { f(); }\n', "src/b.ts": 'import { f } from "./a.ts";\nexport function g() { f(); }\n' });
    const g = codeGraph(i);
    assert.deepEqual(symbolUsers(g, "src/b.ts#g"), [{ symbol: "src/a.ts#f", distance: 1 }, { symbol: "src/c.ts#j", distance: 2 }, { symbol: "src/c.ts#k", distance: 2 }]);
    assert.deepEqual(symbolUsers(g, "src/c.ts#k"), []);
    const unrelatedUses = { ...g, edges: [...g.edges, { kind: "uses" as const, from: "symbol:src/c.ts#k", to: "symbol:src/b.ts#g", typeOnly: false }] };
    assert.deepEqual(dependents(unrelatedUses, { kind: "file", file: "src/b.ts" }), dependents(g, { kind: "file", file: "src/b.ts" }));
    assert.deepEqual(importPath(unrelatedUses, "src/c.ts", "src/b.ts"), importPath(g, "src/c.ts", "src/b.ts"));
  });

  it("G104 G105: findSymbol distinguishes missing symbols from readers without refs", () => {
    const ts = sourceIndex(CACHE_FILES);
    const rs = { ...symbol("src/lib.rs", "parse"), refs: undefined };
    const i = { ...ts, symbols: [...ts.symbols, rs] };
    assert.deepEqual(findSymbol(i, "src/a.ts", "f"), { id: "src/a.ts#f", edges: true });
    assert.deepEqual(findSymbol(i, "src/lib.rs", "parse"), { id: "src/lib.rs#parse", edges: false });
    assert.equal(findSymbol(i, "src/a.ts", "missing"), undefined);
  });
});
