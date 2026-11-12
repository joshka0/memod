import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { codeGraph, dependents, importPath, symbolUsers } from "../src/graph.pure.ts";
import { shapingVersions, type Version } from "../src/history.pure.ts";
import type { CommitChanges, FileRecord, Index, SymbolRecord, Tag, TopicSlug, MemoRef } from "../src/types.ts";
import { assertIntent, compare, decision, doc, edge, INTENT_CASES, LANGUAGE_CASES, sourceIndex, ZIG_MALFORMED } from "./intent-graph-support.ts";

const symbol = (file: string, name: string, tags: Tag[] = []): SymbolRecord => ({ id: `${file}#${name}`, file, symbol: name, line: 1, exported: true, tags, refs: [] });
const file = (name: string): FileRecord => ({ file: name, header: undefined, imports: [] });
const commit = (sha: string, files: string[], symbols: string[]): CommitChanges => ({ sha, date: "2026-11-12T14:20:00+02:00", subject: `subject ${sha}`, files, symbols });

describe("intent graph pure contracts", () => {
  for (const c of [...INTENT_CASES, ...LANGUAGE_CASES]) it(c.name, () => assertIntent(codeGraph(sourceIndex(c.files)), c));

  it(ZIG_MALFORMED.name, { todo: "G124: Zig reports malformed verified but retains the comment's tags (Open)" }, () => assertIntent(codeGraph(sourceIndex(ZIG_MALFORMED.files)), ZIG_MALFORMED));

  it("G116 G117 G119 G121 G122: independent records preserve carriers and deduplicate every intent kind", () => {
    const d: Tag = { kind: "decided", what: "pure", because: "tests need no fs" };
    const tags: Tag[] = [d, d, { kind: "verified", check: "some-check" }, { kind: "verified", check: "some-check" }, { kind: "premise", ref: "1234+1" as MemoRef }, { kind: "premise", ref: "1234+1" as MemoRef }];
    const f: FileRecord = { ...file("a.ts"), header: { module: "x-header" as TopicSlug, pure: true, allowedImports: [], tags } };
    const g = codeGraph({ files: [f, file("b.ts")], symbols: [symbol("a.ts", "f", tags), symbol("a.ts", "spare"), symbol("b.ts", "g", tags)], problems: [] });
    const targets = [["decided", decision("pure", "tests need no fs").id], ["verified", "check:some-check"], ["premise", "memo:1234+1"]] as const;
    assertIntent(g, { name: "independent records", files: {}, nodes: [decision("pure", "tests need no fs"), { id: "check:some-check", kind: "check", name: "some-check" }, { id: "memo:1234+1", kind: "memo", name: "1234+1" }], edges: ["file:a.ts", "symbol:a.ts#f", "symbol:b.ts#g"].flatMap((from) => targets.map(([kind, to]) => edge(kind, from, to))) });
  });

  it("G123: ignored tags give exactly file/symbol/topic nodes and one owns edge", () => {
    const g = codeGraph(sourceIndex(INTENT_CASES.find((c) => c.name.startsWith("G123"))!.files));
    assert.deepEqual(g, { nodes: [{ id: "file:src/a.ts", kind: "file", name: "src/a.ts" }, { id: "symbol:src/a.ts#f", kind: "symbol", name: "src/a.ts#f" }, { id: "topic:x-owned", kind: "topic", name: "x-owned" }], edges: [{ kind: "owns", from: "file:src/a.ts", to: "topic:x-owned", symbols: ["f"] }] });
  });

  it("G127 G130 G131 G138 G139: complete ordering, exact commit metadata and no dangling changes", () => {
    const i = sourceIndex({ "a.ts": 'import { g } from "./b.ts";\nimport "node:fs";\n' + doc("owns: [[x-owned]]", "premise: 1234+1", "verified: some-check", "decided: pure because tests need no fs") + "export function f() { g(); }\n", "b.ts": "export function g() {}\n" });
    const c = commit("a".repeat(40), ["a.ts", "gone.ts"], ["a.ts#f", "a.ts#deleted", "gone.ts#g"]);
    const empty = commit("b".repeat(40), [], []);
    const g = codeGraph(i, [empty, c]);
    assert.deepEqual(g.nodes.map((n) => n.id), ["check:some-check", `commit:${c.sha}`, `commit:${empty.sha}`, decision("pure", "tests need no fs").id, "file:a.ts", "file:b.ts", "memo:1234+1", "package:node:fs", "symbol:a.ts#f", "symbol:b.ts#g", "topic:x-owned"]);
    assert.deepEqual(g.edges.map((e) => e.kind), ["changes", "changes", "decided", "imports", "imports", "owns", "premise", "uses", "verified"]);
    assert.deepEqual(g.nodes.filter((n) => n.kind === "commit"), [c, empty].map((c) => ({ id: `commit:${c.sha}`, kind: "commit", name: c.sha, date: c.date, subject: c.subject })));
    assert.deepEqual(g.edges.filter((e) => e.kind === "changes"), [{ kind: "changes", from: `commit:${c.sha}`, to: "file:a.ts" }, { kind: "changes", from: `commit:${c.sha}`, to: "symbol:a.ts#f" }]);
    assert.deepEqual({ nodes: g.nodes.filter((n) => n.kind !== "commit"), edges: g.edges.filter((e) => e.kind !== "changes") }, codeGraph(i));
    const reversed: Index = { ...i, files: [...i.files].reverse(), symbols: [...i.symbols].reverse().map((s) => ({ ...s, tags: [...s.tags].reverse() })) };
    assert.deepEqual(codeGraph(reversed, [c, empty]), g);
    assert.deepEqual(g.edges, [...g.edges].sort((a, b) => compare(a.kind, b.kind) || compare(a.from, b.from) || compare(a.to, b.to)));
  });

  it("G128: intent edges are never traversed as file imports or symbol uses", () => {
    const base = sourceIndex({ "a.ts": 'import { g } from "./b.ts";\nexport function f() { g(); }\n', "b.ts": "export function g() {}\n", "c.ts": "export function h() {}\n" });
    const tags: Tag[] = [{ kind: "decided", what: "shared", because: "same intent" }, { kind: "verified", check: "some-check" }, { kind: "premise", ref: "1234+1" as MemoRef }];
    const plain = codeGraph(base);
    const tagged = codeGraph({ ...base, symbols: base.symbols.map((s) => ({ ...s, tags })) });
    for (const name of ["a.ts", "b.ts", "c.ts"]) {
      assert.deepEqual(dependents(tagged, { kind: "file", file: name }), dependents(plain, { kind: "file", file: name }));
      for (const to of ["a.ts", "b.ts", "c.ts"]) assert.deepEqual(importPath(tagged, name, to), importPath(plain, name, to));
    }
    assert.deepEqual(symbolUsers(tagged, "b.ts#g"), symbolUsers(plain, "b.ts#g"));
  });

  it("G129 G142: omitted or empty commit input adds no history", () => {
    const i = sourceIndex(INTENT_CASES[0]!.files);
    assert.deepEqual(codeGraph(i, []), codeGraph(i));
    assert.equal(codeGraph(i).nodes.some((n) => n.kind === "commit"), false);
    assert.equal(codeGraph(i).edges.some((e) => e.kind === "changes"), false);
  });
});

const version = (sha: string, source: string): Version => ({ sha, date: "2026-11-12", subject: sha, records: extractRecords("a.ts", source) });
const f = doc("owns: [[x-first]]", "decided: pure because tests need no fs") + "export function f() { return 1; }\n";
const g = doc("owns: [[x-second]]") + "export function g() { return 2; }\n";

describe("shapingVersions public union rule, independent code-change evidence", () => {
  it("G132 G133 G134 G135 G141: code or tags select versions; prose alone and other symbols do not", () => {
    const first = version("first", f + g);
    const code = version("code", f + g.replace("return 2", "return 3"));
    const tag = version("tag", f + g.replace(" * owns: [[x-second]]", " * owns: [[x-second]]\n * decided: x because y").replace("return 2", "return 3"));
    const prose = version("prose", f + g.replace(" * owns: [[x-second]]", " * owns: [[x-second]]\n * decided: x because y\n * Some prose").replace("return 2", "return 3"));
    const unrelated = version("other-symbol", f.replace("return 1", "return 9") + g.replace(" * owns: [[x-second]]", " * owns: [[x-second]]\n * decided: x because y\n * Some prose").replace("return 2", "return 3"));
    const versions = [first, code, tag, prose, unrelated];
    assert.deepEqual(shapingVersions(versions, new Set(["first", "code"]), "g").shown.map((v) => v.sha), ["first", "code", "tag"]);
    assert.deepEqual(shapingVersions(versions, new Set(["first", "other-symbol"]), "f").shown.map((v) => v.sha), ["first", "other-symbol"]);
    assert.deepEqual(shapingVersions(versions, new Set(versions.map((v) => v.sha))).shown, versions);
    assert.deepEqual(shapingVersions(versions, new Set(["first", "code"]), "g").changes.map((c) => [c.version.sha, c.added, c.removed]), [["first", ["owns: [[x-second]]"], []], ["tag", ["decided: x because y"], []]]);
  });

  it("G137: current-name selection follows an owns-preserving rename into earlier tags", () => {
    const first = version("first", f + g);
    const renamed = version("renamed", f.replace("function f", "function h") + g);
    const result = shapingVersions([first, renamed], new Set(), "h");
    assert.deepEqual(result.shown.map((v) => v.sha), ["first", "renamed"]);
    assert.deepEqual(result.changes.map((c) => [c.symbol, c.renamedFrom]), [["f", undefined], ["h", "f"]]);
  });
});
