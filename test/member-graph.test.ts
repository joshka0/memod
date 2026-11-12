import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { codeGraph } from "../src/graph.pure.ts";
import { rustUses } from "../src/rust-uses.pure.ts";
import { swiftUses } from "../src/swift-uses.pure.ts";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { parserId, readCache } from "../src/index-build.ts";
import { sourceIndex } from "./intent-graph-support.ts";
import { command, graph, inRepo, rows } from "./graph-test-support.ts";
import { commitAll, git, write } from "./support.ts";
import { MEMBER_CASES, METHOD_ONLY_CASES } from "./member-graph-cases.ts";

const targets = (g: ReturnType<typeof codeGraph>, from: string) => g.edges.filter(e => e.kind === "uses" && e.from === `symbol:${from}`).map(e => {
  assert.equal(e.typeOnly, false);
  return e.to.slice("symbol:".length);
}).sort();

describe("Rust and Swift symbol edges through the CLI", () => {
  for (const c of MEMBER_CASES) it(c.name, () => {
    inRepo(c.files, dir => {
      const g = graph(dir);
      assert.ok(g.nodes.some(n => n.id === `symbol:${c.from}`), `missing source owner ${c.from}`);
      const actual = targets(g, c.from);
      if (METHOD_ONLY_CASES.has(c.name)) {
        const expected = c.name.startsWith("G197") ? "app/src/lib.rs#Store::get" : "A.swift#Room.join(_:)";
        assert.deepEqual(actual.filter(t => c.name.startsWith("G197") ? t.endsWith("::get") : t.endsWith(".join(_:)")), [expected], c.name);
      } else assert.deepEqual(actual, [...c.targets].sort(), c.name);
    });
  });
  it("G180 G181: members are nodes and their tags form decided and file owns edges", () => {
    inRepo({ "app/src/store.rs": "impl Store {\n/// decided: a because b\n/// owns: [[x-y]]\nfn get(&self) {}\n}", "Room.swift": "struct Room { func join(_ id: Int) {} }" }, dir => {
      const g = graph(dir);
      assert.ok(g.nodes.some(n => n.id === "symbol:app/src/store.rs#Store::get" && n.kind === "symbol"));
      assert.ok(g.nodes.some(n => n.id === "symbol:Room.swift#Room.join(_:)" && n.kind === "symbol"));
      assert.ok(g.edges.some(e => e.kind === "decided" && e.from === "symbol:app/src/store.rs#Store::get"));
      assert.ok(g.edges.some(e => e.kind === "owns" && e.from === "file:app/src/store.rs" && e.to === "topic:x-y"));
    });
  });
  it("G182 G106: uses accepts Rust colons and Swift labels, reports distance and rejects unknown members", () => {
    inRepo({ "app/src/lib.rs": "struct Store;\nimpl Store { fn get(&self) {} }\nfn a(s: Store) { s.get(); }\nfn b() { a(); }", "Room.swift": "struct Room { func join(_ id: Int) {} }\nfunc a(r: Room) { r.join(1) }" }, dir => {
      assert.deepEqual(rows(dir, "uses", "app/src/lib.rs:Store::get"), [[1, "app/src/lib.rs:a"], [2, "app/src/lib.rs:b"]]);
      assert.deepEqual(rows(dir, "uses", "Room.swift:Room.join(_:)"), [[1, "Room.swift:a"]]);
      assert.equal(command(dir, "uses", "app/src/lib.rs:Store::nope").status, 1);
      assert.deepEqual(rows(dir, "uses", `${dir}/app/src/lib.rs:Store::get`), rows(dir, "uses", "./app/src/lib.rs:Store::get"));
    });
  });
  it("G183 R56 S48: history selects Rust trait and inherent members and Swift labelled methods", () => {
    const rust = (get: number, put: number, topic = "x-get") => `struct Config;\nimpl Default for Config { fn default() -> Self { Config } }\nimpl Config {\n/// owns: [[${topic}]]\nfn get(&self) { ${get}; }\nfn put(&self) { ${put}; }\n}`;
    const swift = (n: number) => `struct Room { func join(_ id: Int) { print(${n}) } }`;
    inRepo({ "app/src/lib.rs": rust(1, 1), "Room.swift": swift(1) }, dir => {
      const initial = git(dir, "rev-parse", "HEAD").trim();
      write(dir, { "app/src/lib.rs": rust(2, 1), "Room.swift": swift(2) });
      const get = commitAll(dir, "get and join bodies");
      write(dir, { "app/src/lib.rs": rust(2, 2) });
      const put = commitAll(dir, "put only");
      write(dir, { "app/src/lib.rs": rust(2, 2, "x-get-tag") });
      const tag = commitAll(dir, "get tag only");
      const history = (spec: string) => {
        const r = command(dir, "history", spec);
        assert.equal(r.status, 0, r.stderr);
        return r.stdout;
      };
      const got = history("app/src/lib.rs:Config::get");
      for (const sha of [initial, get, tag]) assert.ok(got.includes(sha.slice(0, 7)), got);
      assert.ok(!got.includes(put.slice(0, 7)), got);
      assert.ok(history("app/src/lib.rs:<Config as Default>::default").includes(initial.slice(0, 7)));
      const joined = history("Room.swift:Room.join(_:)");
      assert.ok(joined.includes(initial.slice(0, 7)) && joined.includes(get.slice(0, 7)), joined);
      assert.ok(!joined.includes(put.slice(0, 7)) && !joined.includes(tag.slice(0, 7)), joined);
    });
  });
  it("G184: cross-file member calls add neither imports nor file uses nor a path", () => {
    inRepo({ "A.swift": "func a(r: Room) { r.join(1) }", "Room.swift": "struct Room { func join(_ id: Int) {} }" }, dir => {
      const g = graph(dir);
      assert.ok(g.edges.some(e => e.kind === "uses" && e.to === "symbol:Room.swift#Room.join(_:)"));
      assert.ok(!g.edges.some(e => e.kind === "imports"));
      assert.deepEqual(rows(dir, "uses", "Room.swift"), []);
      const r = command(dir, "path", "A.swift", "Room.swift");
      assert.equal(r.status, 1);
      assert.equal(r.stderr, "memod: A.swift does not import Room.swift, directly or through other files\n");
    });
  });
  it("G218: graph bytes and both pure resolvers are independent of file order", () => {
    const files = { "app/src/lib.rs": "mod store;\nfn a() { store::get(); }", "app/src/store.rs": "pub fn get() {}", "A.swift": "func a(r: Room) { r.join(1) }", "Room.swift": "struct Room { func join(_ id: Int) {} }" };
    const index = sourceIndex(files);
    for (const resolve of [rustUses, swiftUses]) assert.deepEqual(resolve([...index.files].reverse()), resolve(index.files));
    assert.equal(JSON.stringify(codeGraph(index)), JSON.stringify(codeGraph({ ...index, files: [...index.files].reverse(), symbols: [...index.symbols].reverse(), members: [...index.members].reverse() })));
    inRepo(files, dir => assert.deepEqual(command(dir, "graph"), command(dir, "graph")));
  });
  it("G219: other-file rename changes query edges, never caller records or cached entry", () => {
    const source = "mod store;\nfn a() { store::get(); }";
    inRepo({ "app/src/lib.rs": source, "app/src/store.rs": "/// owns: [[x-store-get]]\npub fn get() {}" }, dir => {
      const before = extractRustRecords("app/src/lib.rs", source);
      assert.deepEqual(targets(graph(dir), "app/src/lib.rs#a"), ["app/src/store.rs#get"]);
      assert.equal(command(dir, "lint").status, 0);
      const cachePath = path.join(dir, ".git/memod/index-cache.json");
      const cache = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      const keys = Object.keys(cache.entries).filter(k => k.startsWith("app/src/lib.rs"));
      assert.ok(keys.length > 0);
      write(dir, { "app/src/store.rs": "/// owns: [[x-store-get]]\npub fn fetch() {}" });
      assert.deepEqual(targets(graph(dir), "app/src/lib.rs#a"), []);
      assert.equal(command(dir, "lint").status, 0);
      assert.deepEqual(extractRustRecords("app/src/lib.rs", source), before);
      const after = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      for (const key of keys) assert.deepEqual(after.entries[key], cache.entries[key]);
    });
  });
  it("R58: pre-member cache parser key is rejected and lint rebuilds names and members", () => {
    inRepo({ "app/src/lib.rs": "impl Store { pub fn get(&self) {} }" }, dir => {
      const cachePath = path.join(dir, ".git/memod/index-cache.json");
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify({ parser: "before-rust-names", entries: { stale: { file: { file: "app/src/lib.rs" }, symbols: [], problems: [] } } }));
      assert.deepEqual(readCache(cachePath, parserId()), {});
      assert.equal(command(dir, "lint").status, 0);
      const cache = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      assert.equal(cache.parser, parserId());
      const values = Object.values(cache.entries) as any[];
      assert.ok(values.some(e => e.file.names?.language === "rust"));
      assert.ok(values.some(e => e.symbols.some((s: any) => s.member && s.symbol === "Store::get")));
    });
  });
  for (const [file, source] of Object.entries({ "app/src/lib.rs": 'impl Store { fn get( { let s = "', "Room.swift": 'struct Room { func join( { let s = "' })) it(`G221: half-edited ${file} still prints a graph`, () => {
    inRepo({ [file]: source }, dir => {
      assert.ok(graph(dir).nodes.some(n => n.id === `file:${file}`));
      const r = file.endsWith("rs") ? extractRustRecords(file, source) : extractSwiftRecords(file, source);
      assert.ok(r.file.names);
    });
  });
});

// The comparison hides member bodies inside a function body, where R50/S37
// exclude their declarations. Blank lines preserve every top-level finding line.
for (const language of ["rust", "swift"]) it(`G220 ${language === "rust" ? "R54" : "S46"}: lint, topics and export telemetry ignore members`, () => {
  const ext = language === "rust" ? "rs" : "swift";
  const member = (name: string) => language === "rust"
    ? `impl ${name} {\n/// owns: [[x-same]]\npub fn owned(&self) {}\npub fn naked(&self) { crate::b::other(); }\n/// verified: absent-check\npub fn checked(&self) {}\n/// owns: malformed\npub fn broken(&self) {}\n}`
    : `extension ${name} {\n/// owns: [[x-same]]\nfunc owned() {}\nfunc naked() { other() }\n/// verified: absent-check\nfunc checked() {}\n/// owns: malformed\nfunc broken() {}\n}`;
  const fileText = (name: string) => (language === "rust" ? `struct ${name};\npub fn top_${name}() {}\n` : `struct ${name} {}\nfunc top_${name}() {}\n`) + member(name);
  const file = (name: string) => `${language === "rust" ? "app/src/" : ""}${name.toLowerCase()}.${ext}`;
  inRepo({ ...(language === "rust" ? { "app/src/lib.rs": "mod a;\nmod b;\n" } : {}), [file("A")]: fileText("A"), [file("B")]: fileText("B") + (language === "rust" ? "\npub fn other() {}\n" : "\nfunc other() {}\n") }, dir => {
    const memberId = `${file("A")}#${language === "rust" ? "A::naked" : "A.naked()"}`;
    assert.ok(targets(graph(dir), memberId).includes(`${file("B")}#other`), "scratch methods must have a real cross-file call");
    const args = ["lint", "--base", "missing-step4-base"];
    const before = command(dir, ...args);
    assert.equal(before.status, 1, before.stderr);
    assert.match(before.stdout, /untagged-export/); // positive control: real top-level findings exist
    assert.doesNotMatch(before.stdout, /duplicate-owner|stale-verification|malformed-tag/);
    const topics = command(dir, "topics");
    assert.equal(topics.status, 0, topics.stderr);
    assert.ok(!topics.stdout.includes("x-same"));
    const eventFile = path.join(dir, ".git/memod/events.jsonl");
    const eventPaths = fs.readdirSync(path.join(dir, ".git/memod"));
    // Find the actual local JSONL log, without configuring a telemetry endpoint.
    const events = eventPaths.filter(n => n.endsWith(".jsonl"));
    const exportsBefore = events.flatMap(n => fs.readFileSync(path.join(dir, ".git/memod", n), "utf8").trim().split("\n").map(l => JSON.parse(l))).filter(e => e.exports !== undefined).at(-1)?.exports;
    for (const name of ["A", "B"]) {
      const original = fs.readFileSync(path.join(dir, file(name)), "utf8");
      // Replacing the container with a function of the same one-line footprint
      // leaves nested declarations outside the member contract. It adds a
      // private top-level function, which has no untagged-export obligation.
      const wrapper = language === "rust" ? `fn hidden_${name}() {` : `private func hidden_${name}() {`;
      write(dir, { [file(name)]: original.replace(language === "rust" ? `impl ${name} {` : `extension ${name} {`, wrapper) });
    }
    const after = command(dir, ...args);
    assert.deepEqual(after, before, "exact lint status, stdout (paths, lines, rules, messages) and stderr");
    assert.deepEqual(command(dir, "topics"), topics);
    const exportsAfter = events.flatMap(n => fs.readFileSync(path.join(dir, ".git/memod", n), "utf8").trim().split("\n").map(l => JSON.parse(l))).filter(e => e.exports !== undefined).at(-1)?.exports;
    if (language === "rust") {
      assert.notEqual(exportsBefore, undefined, `missing export telemetry; logs: ${eventPaths}; expected ${eventFile}`);
      assert.equal(exportsAfter, exportsBefore);
    }
  });
});
