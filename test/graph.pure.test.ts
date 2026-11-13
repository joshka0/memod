import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codeGraph, dependents, findTarget, importPath } from "../src/graph.pure.ts";
import type { Graph, ImportsEdge } from "../src/graph.pure.ts";
import { importLinked } from "../src/imports.pure.ts";
import type { FileRecord, Index, SymbolRecord, TopicSlug } from "../src/types.ts";

const file = (name: string, ...specifiers: string[]): FileRecord => ({
  file: name, header: undefined,
  imports: specifiers.map((specifier, n) => ({ specifier, line: n + 1, typeOnly: false })),
});
const index = (files: FileRecord[], symbols: SymbolRecord[] = []): Index => ({ files, symbols, members: [], problems: [] });
const symbol = (file: string, name: string, line: number, ...topics: string[]): SymbolRecord => ({
  id: `${file}#${name}`, file, symbol: name, line, endLine: line, exported: true,
  tags: topics.map((topic) => ({ kind: "owns", topic: topic as TopicSlug })),
});
const edges = (g: Graph, from: string) => g.edges.filter((e) => e.kind === "imports" && e.from === `file:${from}`);
const targets = (g: Graph, from: string) => edges(g, from).map((e) => e.to).sort();
const target = (name: string) => ({ kind: "file" as const, file: name });
const chain = (...files: FileRecord[]) => codeGraph(index(files));

describe("codeGraph contracts from docs/graph-failures.md", () => {
  it("G1 G2 G3 G4 G7: file, topic and shared package nodes and complete import metadata", () => {
    const g = codeGraph(index([file("b.ts", "node:fs"), file("a.ts", "./b.ts", "node:fs"), file("test/a.test.ts")], [symbol("a.ts", "a", 4, "x-graph-topic")]));
    assert.deepEqual(Object.keys(g).sort(), ["edges", "nodes"]);
    assert.deepEqual(g.nodes, [
      { id: "file:a.ts", kind: "file", name: "a.ts" },
      { id: "file:b.ts", kind: "file", name: "b.ts" },
      { id: "file:test/a.test.ts", kind: "file", name: "test/a.test.ts" },
      { id: "package:node:fs", kind: "package", name: "node:fs" },
      { id: "symbol:a.ts#a", kind: "symbol", name: "a.ts#a", line: 4, endLine: 4 },
      { id: "topic:x-graph-topic", kind: "topic", name: "x-graph-topic" },
    ]);
    assert.deepEqual(edges(g, "a.ts"), [
      { kind: "imports", from: "file:a.ts", to: "file:b.ts", specifier: "./b.ts", line: 1, typeOnly: false },
      { kind: "imports", from: "file:a.ts", to: "package:node:fs", specifier: "node:fs", line: 2, typeOnly: false },
    ]);
    assert.equal(edges(g, "b.ts").length, 1);
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) assert.ok(ids.has(e.from) && ids.has(e.to));
  });

  it("G5 G6: owns symbols are grouped in line order; a header module creates no ownership", () => {
    const a = { ...file("a.ts"), header: { module: "x-header-only" as TopicSlug, pure: false, allowedImports: [], tags: [] } };
    const g = codeGraph(index([a, file("b.ts")], [symbol("a.ts", "late", 20, "x-owned"), symbol("b.ts", "b", 1, "x-owned"), symbol("a.ts", "early", 3, "x-owned")]));
    assert.deepEqual(g.nodes.filter((n) => n.kind === "topic"), [{ id: "topic:x-owned", kind: "topic", name: "x-owned" }]);
    assert.deepEqual(g.edges, [
      { kind: "owns", from: "file:a.ts", to: "topic:x-owned", symbols: ["early", "late"] },
      { kind: "owns", from: "file:b.ts", to: "topic:x-owned", symbols: ["b"] },
    ]);
  });

  it("G8: the empty index has exactly empty nodes and edges", () => {
    assert.deepEqual(codeGraph(index([])), { nodes: [], edges: [] });
  });

  it("G9 G10 G11: arbitrary file, symbol and import order cannot change sorted graph bytes", () => {
    const a = { ...file("z.ts"), imports: [
      { specifier: "./b.ts", line: 9, typeOnly: false },
      { specifier: "./b.ts", line: 2, typeOnly: true },
      { specifier: "./a/../b.ts", line: 2, typeOnly: false },
      { specifier: "./a.ts", line: 10, typeOnly: false },
    ] };
    const files = [a, file("b.ts", "./a.ts"), file("a.ts")];
    const symbols = [symbol("z.ts", "z", 2, "x-z"), symbol("a.ts", "a", 1, "x-a")];
    const g = codeGraph(index(files, symbols));
    assert.deepEqual(g.nodes.map((n) => n.id), ["file:a.ts", "file:b.ts", "file:z.ts", "symbol:a.ts#a", "symbol:z.ts#z", "topic:x-a", "topic:x-z"]);
    assert.deepEqual(g.edges.map((e) => [e.kind, e.from, e.to, "line" in e ? e.line : undefined, "specifier" in e ? e.specifier : undefined]), [
      ["imports", "file:b.ts", "file:a.ts", 1, "./a.ts"],
      ["imports", "file:z.ts", "file:a.ts", 10, "./a.ts"],
      ["imports", "file:z.ts", "file:b.ts", 2, "./a/../b.ts"],
      ["imports", "file:z.ts", "file:b.ts", 2, "./b.ts"],
      ["imports", "file:z.ts", "file:b.ts", 9, "./b.ts"],
      ["owns", "file:a.ts", "topic:x-a", undefined, undefined],
      ["owns", "file:z.ts", "topic:x-z", undefined, undefined],
    ]);
    assert.equal(JSON.stringify(codeGraph(index([...files].reverse().map((f) => ({ ...f, imports: [...f.imports].reverse() })), [...symbols].reverse()))), JSON.stringify(g));
    assert.deepEqual(codeGraph(index(files, symbols)), g);
  });

  it("G13 G14 G16 G17: relative paths, type-only and repeated imports; unindexed paths disappear", () => {
    const a = { ...file("src/a.ts", "./t.ts", "./t.ts", "./data.json", "../copied/a.ts"), imports: [
      { specifier: "./t.ts", line: 1, typeOnly: true },
      { specifier: "./t.ts", line: 2, typeOnly: false },
      { specifier: "./data.json", line: 3, typeOnly: false },
      { specifier: "../copied/a.ts", line: 4, typeOnly: false },
    ] };
    const g = chain(a, file("src/t.ts"), file("src/sub/d.ts", "../t.ts"));
    assert.deepEqual(edges(g, "src/a.ts").map((e) => [(e as ImportsEdge).line, (e as ImportsEdge).typeOnly]), [[1, true], [2, false]]);
    assert.deepEqual(targets(g, "src/sub/d.ts"), ["file:src/t.ts"]);
    assert.equal(g.nodes.filter((n) => n.kind === "package").length, 0);
    assert.deepEqual(dependents(g, target("src/t.ts")), [{ file: "src/a.ts", distance: 1 }, { file: "src/sub/d.ts", distance: 1 }]);
    assert.deepEqual(importPath(g, "src/a.ts", "src/t.ts"), ["src/a.ts", "src/t.ts"]);
  });

  it("G15 G50: traversal cannot pass through a shared package", () => {
    const g = chain(file("a.ts", "node:fs"), file("b.ts", "node:fs"));
    assert.deepEqual(dependents(g, target("a.ts")), []);
    assert.equal(importPath(g, "a.ts", "node:fs"), undefined);
    assert.equal(importPath(g, "a.ts", "b.ts"), undefined);
    assert.deepEqual(dependents(g, target("b.ts")), []);
  });

  for (const c of ["src/c.rs", "src/c/mod.rs"]) it(`G18 G19: Rust crate, super, self and mod candidates (${c})`, () => {
    const g = chain(file("src/a/b.rs", "crate::c::Thing", "super::d::X", "self::e::Y", "self::e"), file(c), file("src/lib.rs"), file("src/a/d.rs"), file("src/a/b/e.rs"));
    assert.deepEqual(targets(g, "src/a/b.rs"), ["file:src/a/b/e.rs", "file:src/a/b/e.rs", "file:src/a/d.rs", `file:${c}`, "file:src/lib.rs"].sort());
  });

  it("G20: external Rust names stay packages and missing local Rust candidates stay absent", () => {
    const g = chain(file("src/a.rs", "std::fmt", "serde::Serialize", "crate::nope::Z", "self::nope::Z", "super::nope::Z"), file("src/std.rs"));
    assert.deepEqual(targets(g, "src/a.rs"), ["package:serde::Serialize", "package:std::fmt"]);
    assert.deepEqual(g.nodes.filter((n) => n.kind === "package").map((n) => n.name), ["serde::Serialize", "std::fmt"]);
  });

  it("G21: Rust workspace links stay within the containing crate", () => {
    const g = chain(file("crates/x/src/a.rs", "crate::b::T"), file("crates/x/src/b.rs"), file("src/b.rs"), file("crates/y/src/b.rs"));
    assert.deepEqual(targets(g, "crates/x/src/a.rs"), ["file:crates/x/src/b.rs"]);
  });

  it("G22: Elixir module resolution finds every defining .ex file, never a .ts namesake", () => {
    const g = chain(file("lib/router.ex", "MyAppWeb.UserController", "Ecto.Query"),
      { ...file("lib/my_app_web/controllers/user_controller.ex"), modules: ["MyAppWeb.UserController"] },
      { ...file("lib/other.ex"), modules: ["MyAppWeb.UserController"] },
      { ...file("src/wrong.ts"), modules: ["MyAppWeb.UserController"] });
    assert.deepEqual(targets(g, "lib/router.ex"), ["file:lib/my_app_web/controllers/user_controller.ex", "file:lib/other.ex", "package:Ecto.Query"]);
  });

  it("G23 G24 G50: Kotlin declaration, member, wildcard and same-package uses", () => {
    const g = chain(file("ui/Caller.kt", "com.example.ui.UserCard", "com.example.theme.Colors.Primary", "com.example.theme.*", "kotlinx.coroutines.launch"),
      { ...file("ui/Card.kt"), modules: ["com.example.ui.UserCard"] },
      { ...file("theme/Colors.kt"), modules: ["com.example.theme.Colors"] },
      { ...file("theme/Other.kt"), modules: ["com.example.theme.Other"] },
      { ...file("theme/dark/Dark.kt"), modules: ["com.example.theme.dark.Dark"] },
      { ...file("ui/Box.kt"), uses: ["ui.Dimens", "ui.Missing"] },
      { ...file("ui/Dimens.kt"), modules: ["ui.Dimens"] });
    assert.deepEqual(targets(g, "ui/Caller.kt"), ["file:theme/Colors.kt", "file:theme/Colors.kt", "file:theme/Other.kt", "file:ui/Card.kt", "package:kotlinx.coroutines.launch"]);
    assert.deepEqual(edges(g, "ui/Box.kt"), [{ kind: "imports", from: "file:ui/Box.kt", to: "file:ui/Dimens.kt", specifier: "ui.Dimens", typeOnly: false, samePackageUse: true }]);
    assert.deepEqual(importPath(g, "ui/Box.kt", "ui/Dimens.kt"), ["ui/Box.kt", "ui/Dimens.kt"]);
    assert.deepEqual(dependents(g, target("ui/Dimens.kt")), [{ file: "ui/Box.kt", distance: 1 }]);
  });

  it("G25: Zig paths resolve against their folder and std stays a package", () => {
    const g = chain(file("src/main.zig", "store.zig", "std"), file("src/store.zig"), file("src/sub/e.zig", "../f.zig"), file("src/f.zig"));
    assert.deepEqual(targets(g, "src/main.zig"), ["file:src/store.zig", "package:std"]);
    assert.deepEqual(targets(g, "src/sub/e.zig"), ["file:src/f.zig"]);
  });

  it("G26: Swift files share no import edge", () => {
    assert.deepEqual(chain(file("A.swift", "B"), file("B.swift", "A")).edges.filter((e) => e.to.startsWith("file:")), []);
  });

  it("G27 G28: TypeScript self-imports and Rust self candidates give no self edge", () => {
    const g = chain(file("src/a.ts", "./a.ts"), file("src/a.rs", "self::Thing"));
    assert.deepEqual(g.edges, []);
    assert.deepEqual(dependents(g, target("src/a.ts")), []);
  });
});

describe("pure traversal and target contracts", () => {
  it("G29 G30: cyclic graphs terminate, omit the starting file and keep shortest distances", () => {
    const g = chain(file("a.ts", "./b.ts"), file("b.ts", "./c.ts"), file("c.ts", "./a.ts"));
    assert.deepEqual(dependents(g, target("a.ts")), [{ file: "c.ts", distance: 1 }, { file: "b.ts", distance: 2 }]);
    const two = chain(file("a.ts", "./b.ts"), file("b.ts", "./a.ts"));
    assert.deepEqual(importPath(two, "a.ts", "b.ts"), ["a.ts", "b.ts"]);
    assert.deepEqual(importPath(two, "b.ts", "a.ts"), ["b.ts", "a.ts"]);
  });

  it("G32 G33 G34 G35: dependents use minimum distance, sort ties and return an empty list for a leaf", () => {
    const g = chain(file("z.ts", "./a.ts", "./c.ts"), file("a.ts", "./c.ts"), file("b.ts", "./c.ts"), file("c.ts"), file("top.ts", "./a.ts"));
    assert.deepEqual(dependents(g, target("c.ts")), [{ file: "a.ts", distance: 1 }, { file: "b.ts", distance: 1 }, { file: "z.ts", distance: 1 }, { file: "top.ts", distance: 2 }]);
    assert.deepEqual(dependents(g, target("top.ts")), []);
  });

  it("G37 G38: every owner stays at zero and other files take their nearest owner once", () => {
    const g = codeGraph(index([file("a.ts", "./b.ts"), file("b.ts"), file("c.ts", "./a.ts", "./b.ts"), file("d.ts", "./c.ts")], [symbol("b.ts", "b", 1, "x-shared"), symbol("a.ts", "a", 1, "x-shared")]));
    for (const topic of ["x-shared", "[[x-shared]]"]) {
      const t = findTarget(g, topic, topic)!;
      assert.deepEqual(t, { kind: "topic", topic: "x-shared", owners: ["a.ts", "b.ts"] });
      assert.deepEqual(dependents(g, t), [{ file: "a.ts", distance: 0 }, { file: "b.ts", distance: 0 }, { file: "c.ts", distance: 1 }, { file: "d.ts", distance: 2 }]);
    }
  });

  it("G38: importing owners along unequal routes chooses the shorter route", () => {
    const g = codeGraph(index([file("a.ts", "./b.ts"), file("b.ts"), file("bridge.ts", "./b.ts"), file("caller.ts", "./bridge.ts", "./a.ts")], [symbol("a.ts", "a", 1, "x-shared"), symbol("b.ts", "b", 1, "x-shared")]));
    assert.deepEqual(dependents(g, findTarget(g, "x-shared", "x-shared")!), [
      { file: "a.ts", distance: 0 }, { file: "b.ts", distance: 0 },
      { file: "bridge.ts", distance: 1 }, { file: "caller.ts", distance: 1 },
    ]);
  });

  it("G50: one path can contain both a type-only edge and a Kotlin same-package use", () => {
    const g = chain({ ...file("a.ts"), imports: [{ specifier: "./ui/Box.kt", line: 1, typeOnly: true }] },
      { ...file("ui/Box.kt"), uses: ["ui.Dimens"] }, { ...file("ui/Dimens.kt"), modules: ["ui.Dimens"] });
    assert.deepEqual(importPath(g, "a.ts", "ui/Dimens.kt"), ["a.ts", "ui/Box.kt", "ui/Dimens.kt"]);
    assert.deepEqual(dependents(g, target("ui/Dimens.kt")), [{ file: "ui/Box.kt", distance: 1 }, { file: "a.ts", distance: 2 }]);
  });

  it("G39 G40 G41: findTarget rejects absent names and packages and prefers a file to a same-named topic", () => {
    const g = codeGraph(index([file("a.ts", "node:fs")], [symbol("a.ts", "a", 1, "a.ts")]));
    assert.deepEqual(findTarget(g, "a.ts", "a.ts"), target("a.ts"));
    for (const name of ["missing.ts", "x-absent", "node:fs"]) assert.equal(findTarget(g, name, name), undefined);
  });

  it("G43 G44 G45 G46 G47 G48 G49: paths are directed, shortest, deterministic and require indexed ends", () => {
    const g = chain(file("a.ts", "./d.ts", "./c.ts", "./b.ts"), file("b.ts", "./z.ts"), file("c.ts", "./z.ts"), file("d.ts", "./z.ts"), file("z.ts"), file("alone.ts"));
    assert.deepEqual(importPath(g, "a.ts", "z.ts"), ["a.ts", "b.ts", "z.ts"]);
    assert.deepEqual(importPath(g, "a.ts", "b.ts"), ["a.ts", "b.ts"]);
    assert.deepEqual(importPath(g, "a.ts", "a.ts"), ["a.ts"]);
    for (const [a, b] of [["z.ts", "a.ts"], ["a.ts", "alone.ts"], ["missing.ts", "a.ts"], ["a.ts", "missing.ts"], ["missing.ts", "missing.ts"]]) assert.equal(importPath(g, a!, b!), undefined);
  });

  it("G58: importLinked retains both argument orders, including an unindexed Rust candidate", () => {
    const i = index([file("src/a/b.rs", "crate::c::Thing"), file("src/c.rs"), file("src/no.ts")]);
    for (const candidate of ["src/c.rs", "src/c/mod.rs", "src/lib.rs", "src/main.rs"]) {
      assert.equal(importLinked(i, "src/a/b.rs", candidate), true, candidate);
      assert.equal(importLinked(i, candidate, "src/a/b.rs"), true, candidate);
    }
    assert.equal(importLinked(i, "src/a/b.rs", "src/no.ts"), false);
    assert.equal(importLinked(i, "src/no.ts", "src/a/b.rs"), false);
  });

  it("G58: prior language links retain both argument orders and type-only imports count", () => {
    const i = index([
      { ...file("a.ts"), imports: [{ specifier: "./b.ts", line: 1, typeOnly: true }] }, file("b.ts"),
      file("main.zig", "store.zig"), file("store.zig"),
      file("router.ex", "App.User"), { ...file("nested/user.ex"), modules: ["App.User"] },
      file("Caller.kt", "ui.Card"), { ...file("Card.kt"), modules: ["ui.Card"] },
      { ...file("Box.kt"), uses: ["ui.Dimens"] }, { ...file("Dimens.kt"), modules: ["ui.Dimens"] },
    ]);
    for (const [a, b] of [["a.ts", "b.ts"], ["main.zig", "store.zig"], ["router.ex", "nested/user.ex"], ["Caller.kt", "Card.kt"], ["Box.kt", "Dimens.kt"]]) {
      assert.equal(importLinked(i, a!, b!), true, `${a} -> ${b}`);
      assert.equal(importLinked(i, b!, a!), true, `${b} -> ${a}`);
    }
  });
});
