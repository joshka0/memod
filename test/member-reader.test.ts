import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import type { RustNames, SwiftNames } from "../src/types.ts";

const rust = (text: string) => extractRustRecords("app/src/lib.rs", text);
const swift = (text: string) => extractSwiftRecords("Room.swift", text);
const members = (r: ReturnType<typeof rust>) => r.symbols.filter(s => s.member);
const top = (r: ReturnType<typeof rust>) => r.symbols.filter(s => !s.member);
const rn = (text: string) => rust(text).file.names as RustNames;
const sn = (text: string) => swift(text).file.names as SwiftNames;
const memberNames = (r: ReturnType<typeof rust>) => members(r).map(s => s.symbol);

// Expectations are from R41-R65 / S35-S55 and ADR 0005, independent of scanner internals.
describe("Rust member records", () => {
  it("R41: inherent methods have qualified ids, fn lines and pub visibility", () => {
    const r = rust("impl Store {\npub fn get(&self) {}\nfn put(&self) {}\n}");
    assert.deepEqual(members(r).map(s => [s.symbol, s.id, s.line, s.exported]), [
      ["Store::get", "app/src/lib.rs#Store::get", 2, true], ["Store::put", "app/src/lib.rs#Store::put", 3, false],
    ]);
  });
  it("R42: trait implementation exports its member without pub", () => {
    const r = members(rust("impl Default for Config { fn default() -> Self { Config {} } }"));
    assert.deepEqual(r.map(s => [s.symbol, s.exported]), [["<Config as Default>::default", true]]);
  });
  it("R43: trait requirements and defaults are exported members", () => {
    const r = rust("trait Store { fn get(&self); fn all(&self) {} }");
    assert.deepEqual(top(r).map(s => s.symbol), ["Store"]);
    assert.deepEqual(members(r).map(s => [s.symbol, s.exported]), [["Store::get", true], ["Store::all", true]]);
  });
  it("R44: generics survive, whitespace normalizes, where clauses do not enter names", () => {
    assert.deepEqual(memberNames(rust("impl<T: Clone> Wrapper<T> where T: Send { fn new() {} }\nimpl<T> From<T> for Wrapper<T> { fn from(x: T) {} }")), ["Wrapper<T>::new", "<Wrapper<T> as From<T>>::from"]);
  });
  it("R45: one method name in two types retains two records and ids", () => {
    const r = members(rust("impl A { fn new() {} }\nimpl B { fn new() {} }"));
    assert.deepEqual(r.map(s => s.symbol), ["A::new", "B::new"]);
    assert.equal(new Set(r.map(s => s.id)).size, 2);
  });
  it("R46: two trait implementations retain distinct fmt members", () => {
    assert.deepEqual(memberNames(rust("impl Display for A { fn fmt(&self) {} }\nimpl Debug for A { fn fmt(&self) {} }")), ["<A as Display>::fmt", "<A as Debug>::fmt"]);
  });
  it("R47: inline modules qualify items and impls; external mod adds no record", () => {
    const r = rust("mod tests { fn helper() {} struct Fake; impl Fake { fn new() {} } }\nmod a { mod b { fn f() {} } }\nmod x;");
    assert.deepEqual(memberNames(r), ["tests::helper", "tests::Fake", "tests::Fake::new", "a::b::f"]);
    assert.equal(members(r).find(s => s.symbol === "tests::Fake")?.typeOnly, true);
  });
  it("R48: associated constants and types give members with correct typeOnly", () => {
    assert.deepEqual(members(rust("impl A { const MAX: u8 = 1; type Out = u8; }")).map(s => [s.symbol, s.typeOnly === true]), [["A::MAX", false], ["A::Out", true]]);
  });
  it("R49: extern blocks add no container name and no top-level record", () => {
    const r = rust('extern "C" { pub fn ghostty_new(); }\nmod ffi { extern "C" { pub fn other(); } }');
    assert.deepEqual(top(r), []);
    assert.deepEqual(memberNames(r), ["ghostty_new", "ffi::other"]);
  });
  it("R50: function, initializer and macro bodies do not create member records", () => {
    const r = rust("fn a() { fn local() {} struct Local; impl Local { fn f() {} } }\nconst _: () = { fn hidden() {} };\nmacro_rules! m { () => { fn hidden() {} } }\nm! { fn hidden() {} }");
    assert.deepEqual(memberNames(r), []);
  });
  it("R51: doc tags attach across attributes, detach across blanks and never cross same-line code", () => {
    const r = rust("impl A {\n/// owns: [[x-y]]\n/// decided: a because b\n#[inline]\nfn a() {}\n/// owns: [[x-z]]\n\nfn b() {} fn c() {}\n}");
    assert.deepEqual(members(r).map(s => s.tags), [[{ kind: "owns", topic: "x-y" }, { kind: "decided", what: "a", because: "b" }], [], []]);
  });
  it("R52: malformed member tags neither attach nor become findings", () => {
    const r = rust("impl A {\n/// owns: x\nfn a() {}\n}\n/// owns: broken\nfn b() {}");
    assert.deepEqual(members(r)[0]!.tags, []);
    assert.deepEqual(r.problems.map(p => [p.rule, p.line]), [["malformed-tag", 5]]);
  });
  it("R53: member hashes ignore docs and attributes but include body and pub token", () => {
    const h = (doc: string, attr: string, body: string, visibility = "pub ") => members(rust(`impl A {\n/// ${doc}\n#[${attr}]\n${visibility}fn a() { ${body} }\n}`))[0]!.codeHash;
    assert.equal(h("one", "inline", "1;"), h("two", "cold", "1;"));
    assert.notEqual(h("one", "inline", "1;"), h("one", "inline", "2;"));
    assert.notEqual(h("one", "inline", "1;"), h("one", "inline", "1;", ""));
  });
  it("R55: top-level records come first and retain ids, lines, tags, hashes and imports", () => {
    const base = "use std::fmt;\n/// owns: [[x-y]]\npub fn top() {}\n";
    const before = rust(base), after = rust(base + "impl A { fn member() {} }\npub fn last() {}");
    assert.deepEqual(top(after)[0], top(before)[0]);
    assert.deepEqual(after.file.imports, before.file.imports);
    assert.deepEqual(after.problems, before.problems);
    assert.deepEqual(after.symbols.map(s => s.symbol), ["top", "last", "A::member"]);
  });
  for (const source of ['impl A { fn f() {', 'impl A { fn f(', 'impl<T', 'impl A { fn f() { let x = "', 'impl A { fn f() { )']) it(`R57: half-edited Rust never throws: ${source}`, () => {
    const r = rust(source);
    assert.equal(r.file.names?.language, "rust");
    assert.ok(Array.isArray(r.symbols));
  });
  it("R59: names preserve source order, parents and ownership inside a method body", () => {
    const n = rn("impl A { fn a() { fn nested() {} } }\nextern \"C\" { fn foreign(); }");
    assert.deepEqual(n.items.map(i => [i.name, i.parent, i.symbol, i.body === true]), [["A", -1, undefined, true], ["a", 0, "A::a", true], ["nested", 1, "A::a", true], ["foreign", -1, "foreign", false]]);
  });
  it("R60: use trees retain aliases, globs and scopes and drop as underscore", () => {
    const n = rn("use a::{b, c as d, e::*}; use x as _;\nmod m { use z::f; fn a() { use q::g; } }");
    assert.deepEqual(n.uses, [{ scope: -1, path: ["a", "b"], name: "b" }, { scope: -1, path: ["a", "c"], name: "d" }, { scope: -1, path: ["a", "e"], name: "*" }, { scope: 0, path: ["z", "f"], name: "f" }, { scope: 1, path: ["q", "g"], name: "g" }]);
  });
  it("R61: forms, path segments and exclusions belong to file names", () => {
    const n = rn("use a::b;\n#[attribute]\nfn owner() { f(x); a::b::f(); v.f(); m!(); }\nmacro_rules! m { () => { $crate::x(); } }");
    assert.ok(n.refs.some(r => r.form === "bare" && r.name === "f"));
    assert.ok(n.refs.some(r => r.form === "path" && r.name === "f" && JSON.stringify(r.path) === '["a","b"]'));
    assert.ok(n.refs.some(r => r.form === "method" && r.name === "f"));
    assert.ok(n.refs.some(r => r.form === "macro" && r.name === "m"));
    assert.ok(n.refs.some(r => r.form === "path" && r.name === "x" && r.path?.[0] === "crate"));
    assert.ok(!n.refs.some(r => ["owner", "attribute", "b"].includes(r.name)));
  });
  it("R62: receivers retain the type evidence without resolving it", () => {
    const n = rn("impl App { fn a(&self, x: Box) { self.a(); let s: Store = todo!(); s.b(); let t = make(); t.c(); x.f.d(); g()?.e(); Self::new().f(); let c = |z| z.h(); } }");
    const receiver = (name: string) => n.refs.find(r => r.form === "method" && r.name === name)?.receiver;
    assert.deepEqual(receiver("a"), { type: "App" });
    assert.deepEqual(receiver("b"), { type: "Store" });
    assert.deepEqual(receiver("c"), { call: "make" });
    assert.deepEqual(receiver("d"), { field: "f", of: { type: "Box" } });
    assert.deepEqual(receiver("e"), { try: { call: "g" } });
    assert.deepEqual(receiver("f"), { path: ["Self", "new"] });
    assert.equal(receiver("h"), undefined);
  });
  it("R63: later let shadowing does not rewrite an earlier receiver", () => {
    const n = rn("fn f() { let s: Store = todo!(); s.get(); let s: Cache = todo!(); s.put(); }");
    assert.deepEqual(n.refs.find(r => r.name === "get")?.receiver, { type: "Store" });
    assert.deepEqual(n.refs.find(r => r.name === "put")?.receiver, { type: "Cache" });
  });
  it("R64: a bound non-call is marked bound, while calls are not", () => {
    const n = rn("fn a() { let f = 1; g(f); f(); }");
    assert.equal(n.refs.find(r => r.name === "f" && r.bound)?.bound, true);
    assert.ok(n.refs.some(r => r.name === "f" && !r.bound));
  });
  it("R65: repeated references deduplicate within, never between, owners", () => {
    const n = rn("fn a() { g(); g(); }\nfn b() { g(); }");
    assert.deepEqual(n.refs.filter(r => r.name === "g").map(r => r.item), [0, 1]);
  });
});

describe("Swift member records", () => {
  for (const kind of ["class", "struct", "enum", "actor", "protocol", "extension"]) it(`S35: ${kind} methods retain labels and empty argument lists`, () => {
    assert.deepEqual(memberNames(swift(`${kind} Room { func join(_ id: Int, as name: String) {}\nfunc reset() {} }`)), ["Room.join(_:as:)", "Room.reset()"]);
  });
  it("S36: init, failable init, subscript and deinit have member names", () => {
    assert.deepEqual(memberNames(swift("class Room {\ninit(id: Int) {}\ninit?() {}\nsubscript(i: Int) -> Int { 1 }\ndeinit {}\n}")), ["Room.init(id:)", "Room.init()", "Room.subscript(i:)", "Room.deinit"]);
  });
  it("S37: properties count but locals, closure and computed-property bindings do not", () => {
    assert.deepEqual(memberNames(swift("struct Room {\nvar name: String\nlet id = 1\nstatic var shared = Room()\nvar body: some View { let local = 1; return local }\nfunc f() { let x = 1; var y = 2 }\n}")), ["Room.name", "Room.id", "Room.shared", "Room.body", "Room.f()"]);
  });
  it("S38: nested types qualify methods and protocol and typealias members are typeOnly", () => {
    const r = swift("struct Outer { enum Kind { case a; func f() {} }\nprotocol P {}\ntypealias Id = Int\n}");
    assert.deepEqual(memberNames(r), ["Outer.Kind", "Outer.Kind.f()", "Outer.P", "Outer.Id"]);
    assert.ok(members(r).filter(s => ["Outer.P", "Outer.Id"].includes(s.symbol)).every(s => s.typeOnly));
  });
  it("S39: one method name in two types gives two ids", () => {
    const r = members(swift("struct A { func run() {} }\nstruct B { func run() {} }"));
    assert.deepEqual(r.map(s => s.symbol), ["A.run()", "B.run()"]);
    assert.equal(new Set(r.map(s => s.id)).size, 2);
  });
  it("S40: labels distinguish overload records", () => {
    assert.deepEqual(memberNames(swift("struct Room { func toggle(_ c: C) {}\nfunc toggle(id: Int, route: R) {} }")), ["Room.toggle(_:)", "Room.toggle(id:route:)"]);
  });
  it("S41: extensions use the type as written and give no extension record", () => {
    const r = swift("extension Room { func leave() {} }\nextension Foo.Bar { func f() {} }");
    assert.deepEqual(top(r), []);
    assert.deepEqual(memberNames(r), ["Room.leave()", "Foo.Bar.f()"]);
  });
  it("S42: private, fileprivate and the documented private(set) limit are hidden and unexported", () => {
    const text = "struct Room {\nprivate func a() {}\nfileprivate func b() {}\nprivate(set) var c = 1\nfunc d() {}\n}";
    assert.deepEqual(members(swift(text)).map(s => s.exported), [false, false, false, true]);
    assert.deepEqual(sn(text).items.filter(i => i.parent === 0).map(i => i.hidden === true), [true, true, true, false]);
  });
  it("S43: docs attach across attributes, but not same-line code", () => {
    assert.deepEqual(members(swift("struct Room {\n/// owns: [[x-y]]\n@MainActor\nfunc a() {} func b() {}\n}")).map(s => s.tags), [[{ kind: "owns", topic: "x-y" }], []]);
  });
  it("S44: malformed member tags create neither tags nor problems", () => {
    const r = swift("struct Room {\n/// owns: bad\nfunc f() {}\n}");
    assert.deepEqual(members(r)[0]!.tags, []);
    assert.deepEqual(r.problems, []);
  });
  it("S45: hashes ignore docs, include same-line attributes and modifiers, and stop at line end without a body", () => {
    const h = (doc: string, modifier: string, value: string) => members(swift(`struct Room {\n/// ${doc}\n${modifier} var x = ${value}\n}`))[0]!.codeHash;
    assert.equal(h("one", "static", "1"), h("two", "static", "1"));
    assert.notEqual(h("one", "static", "1"), h("one", "", "1"));
    assert.notEqual(h("one", "static", "1"), h("one", "static", "2"));
    const a = members(swift("struct Room {\n@MainActor func f() {}\n}"))[0]!;
    const b = members(swift("struct Room {\nfunc f() {}\n}"))[0]!;
    assert.notEqual(a.codeHash, b.codeHash);
  });
  it("S47: top-level records come first and remain equal after an extension is appended", () => {
    const text = "import AppKit\n/// owns: [[x-y]]\nfunc top() {}\n";
    const before = swift(text), after = swift(text + "extension Room { func f() {} }\nfunc last() {}\n");
    assert.deepEqual(top(after)[0], top(before)[0]);
    assert.deepEqual(after.file.imports, before.file.imports);
    assert.deepEqual(after.problems, before.problems);
    assert.deepEqual(after.symbols.map(s => s.symbol), ["top", "last", "Room.f()"]);
  });
  for (const source of ['struct Room { func f() {', 'struct Room { func f(', 'struct Room { func f() { let s = "', 'struct Room { func f() { let s = "\\(f(']) it(`S49: half-edited Swift never throws: ${source}`, () => {
    const r = swift(source);
    assert.equal(r.file.names?.language, "swift");
    assert.ok(Array.isArray(r.symbols));
  });
  it("S50: operators and tuple bindings give no member", () => {
    assert.deepEqual(memberNames(swift("struct Room { static func + (a: Room, b: Room) -> Room { a }\nlet (a, b) = f()\n}")), []);
  });
  it("S51: items retain source order, parents, parameter defaults, closures and inheritance", () => {
    const n = sn("class Room: Base, P {\nfunc run(force: Bool = false, _ body: () -> Void) -> Self { body() }\n}");
    assert.deepEqual(n.items.map(i => [i.name, i.parent, i.symbol]), [["Room", -1, "Room"], ["run", 0, "Room.run(force:_:)" ]]);
    assert.deepEqual(n.items[0]!.inherits, ["Base", "P"]);
    assert.deepEqual(n.items[1]!.params, [{ label: "force", optional: true }, { label: "_", closure: true }]);
    assert.equal(n.items[1]!.returns, "Room");
  });
  it("S52: returns and properties retain the base type, including optional and Self", () => {
    const n = sn("func make() -> Room? { nil }\nstruct Room {\ninit() {}\nfunc copy() -> Self { self }\nvar r: some Room\nlet s = Room()\n}");
    assert.equal(n.items.find(i => i.name === "make")?.returns, "Room");
    assert.equal(n.items.find(i => i.kind === "init")?.returns, "Room");
    assert.equal(n.items.find(i => i.name === "copy")?.returns, "Room");
    assert.deepEqual(n.items.filter(i => ["r", "s"].includes(i.name)).map(i => i.property), ["Room", "Room"]);
  });
  it("S53: references carry forms, labels and trailing closures", () => {
    const n = sn("func f() { free(1, as: 2); x.member(id: 1); x.run() { }; let r = Room() }");
    assert.ok(n.refs.some(r => r.form === "bare" && r.name === "free" && JSON.stringify(r.labels) === '["_","as"]'));
    assert.ok(n.refs.some(r => r.form === "member" && r.name === "member" && JSON.stringify(r.labels) === '["id"]'));
    assert.ok(n.refs.some(r => r.form === "member" && r.name === "run" && r.trailing));
    assert.ok(n.refs.some(r => r.form === "type" && r.name === "Room"));
  });
  it("S54: parameter, local and closure bindings suppress bare call references", () => {
    const n = sn("func f(room: () -> Void) { room(); let local = {}; local(); let c = { other in other() }; free() }");
    assert.ok(!n.refs.some(r => ["room", "local", "other"].includes(r.name)));
    assert.ok(n.refs.some(r => r.name === "free"));
  });
  it("S55: receiver evidence includes self, annotations, constructors, calls and properties", () => {
    const n = sn("struct App {\nvar room: Room\nfunc f(x: Box) { self.a(); let r: Room; r.b(); Room().c(); make().d(); x.y.e(); room.f(); .g() }\n}");
    const receiver = (name: string) => n.refs.find(r => r.form === "member" && r.name === name)?.receiver;
    assert.deepEqual(receiver("a"), { type: "App" });
    assert.deepEqual(receiver("b"), { type: "Room" });
    assert.deepEqual(receiver("c"), { named: "Room" });
    assert.deepEqual(receiver("d"), { call: "make", labels: [] });
    assert.deepEqual(receiver("e"), { property: "y", of: { type: "Box" } });
    assert.deepEqual(receiver("f"), { property: "room", of: { type: "App" } });
    assert.equal(receiver("g"), undefined);
  });
});
