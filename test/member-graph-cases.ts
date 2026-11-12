/** Contract-derived symbol edges, from G185-G217. Nothing here reads resolver internals. */
export interface MemberCase { name: string; files: Record<string, string>; from: string; targets: string[] }
const file = "app/src/lib.rs";
const rs = (name: string, text: string, targets: string[], owner = "a"): MemberCase => ({ name, files: { [file]: text }, from: `${file}#${owner}`, targets: targets.map(s => `${file}#${s}`) });
const sw = (name: string, text: string, targets: string[], owner = "a"): MemberCase => ({ name, files: { "A.swift": text }, from: `A.swift#${owner}`, targets: targets.map(s => `A.swift#${s}`) });
const use = (name: string, entry: string, body: string, targets: string[], extra: Record<string, string> = {}): MemberCase => ({ name, files: { [file]: `mod store;\n${entry}\nfn a() { ${body} }`, "app/src/store.rs": "pub fn get() {}\n", ...extra }, from: `${file}#a`, targets });
const get = "app/src/store.rs#get";
const store = "struct Store;\nimpl Store { fn get(&self) {} fn new() -> Self { Store } }\nstruct Cache;\nimpl Cache { fn get(&self) {} }\n";
export const MEMBER_CASES: MemberCase[] = [
  rs("G185: inner function suppresses the module function and its self edge", "fn h() {}\nfn a() { fn h() {} h(); }", []),
  rs("G186: module-local call resolves; an absent name gives none", "fn h() {}\nfn a() { h(); missing(); }", ["h"]),
  use("G187: explicit use resolves and std use stays external", "use crate::store::get; use std::fs::read;", 'get(); read("x");', [get]),
  use("G188: alias resolves but unimported original name does not", "use crate::store::get as fetch;", "fetch();", [get]),
  use("G188: original name is unavailable behind alias", "use crate::store::get as fetch;", "get();", []),
  use("G189: one glob resolves", "use crate::store::*;", "get();", [get]),
  use("G189: competing glob names give no edge", "mod other; use crate::store::*; use crate::other::*;", "get();", [], { "app/src/other.rs": "pub fn get() {}" }),
  { name: "G190: reexport reaches the declaring symbol", files: { [file]: "mod store; mod caller; pub use store::get;", "app/src/store.rs": "pub fn get() {}", "app/src/caller.rs": "use crate::get;\nfn a() { get(); }" }, from: "app/src/caller.rs#a", targets: [get] },
  use("G191: crate and self module paths resolve, missing module does not", "mod gone;", "crate::store::get(); self::store::get(); gone::get();", [get]),
  { name: "G191: net module resolves super and its own child directory", files: { [file]: "mod net; mod store;", "app/src/net.rs": "mod store;\nfn a() { super::store::get(); self::store::local(); }", "app/src/store/mod.rs": "pub fn get() {}", "app/src/net/store.rs": "pub fn local() {}" }, from: "app/src/net.rs#a", targets: ["app/src/store/mod.rs#get", "app/src/net/store.rs#local"] },
  { name: "G192: crate folder and hyphen normalization resolve from another crate", files: { "app-x/src/lib.rs": "pub mod store;", "app-x/src/store.rs": "pub fn get() {}", "tool/src/main.rs": "use app_x::store::get;\nfn a() { get(); }" }, from: "tool/src/main.rs#a", targets: ["app-x/src/store.rs#get"] },
  { name: "G192: repo-root crate has no name", files: { "src/lib.rs": "pub fn get() {}", "tests/use.rs": "use root::get;\nfn a() { get(); }" }, from: "tests/use.rs#a", targets: [] },
  rs("G193: type paths yield type plus existing member", store + "fn a() { Store::new(); Store::nope(); }", ["Store", "Store::new"]),
  rs("G194: self and Self resolve within the impl; missing member gives none", store + "impl Store { fn a(&self) { self.get(); Self::new(); self.nope(); } }", ["Store::get", "Store::new"], "Store::a"),
  rs("G195: inherent member wins over the trait implementation", "struct A; trait T {}\nimpl A { fn run(&self) {} }\nimpl T for A { fn run(&self) {} }\nfn a(x: A) { x.run(); }", ["A::run"]),
  rs("G195: trait implementation is reached when no inherent member exists", "struct A; trait T {}\nimpl T for A { fn run(&self) {} }\nfn a(x: A) { x.run(); }", ["<A as T>::run"]),
  rs("G196: missing implementation method reaches the trait default", "struct A; trait T { fn d(&self) {} }\nimpl T for A {}\nfn a(x: A) { x.d(); }", ["T::d"]),
  ...[
    ["parameter", "fn a(s: &Store) { s.get(); }"],
    ["annotated local", "fn a() { let s: Store = todo!(); s.get(); }"],
    ["Self constructor", "fn a() { let s = Store::new(); s.get(); }"],
    ["try", "fn load() -> Result<Store> { todo!() }\nfn a() { let s = load()?; s.get(); }"],
    ["unwrap", "fn make() -> Option<Store> { todo!() }\nfn a() { make().unwrap().get(); }"],
    ["lock", "fn a(m: Mutex<Store>) { m.lock().unwrap().get(); }"],
    ["Arc", "fn a(s: Arc<Store>) { s.get(); }"],
  ].map(([label, source]) => rs(`G197: typed ${label} receiver reaches Store::get`, store + source, [], "a")),
  rs("G197: field receiver reaches the declared field type", store + "struct App { store: Store }\nimpl App { fn a(&self) { self.store.get(); } }", ["Store::get"], "App::a"),
  rs("G198: an unknown closure receiver is ambiguous between two types", "impl Store { fn get(&self) {} }\nimpl Cache { fn get(&self) {} }\nfn a() { let c = |s| s.get(); }", []),
  rs("G198 G199: one unknown receiver method is reached", "impl Store { fn get(&self) {} }\nfn a() { let c = |s| s.get(); }", ["Store::get"]),
  rs("G199: unknown receiver reaches the sole method", "impl Store { fn flush(&self) {} }\nfn a() { x.flush(); }", ["Store::flush"]),
  rs("G199: an external typed call disables unknown-receiver guessing", "impl Store { fn flush(&self) {} }\nfn external(v: Vec<u8>) { v.flush(); }\nfn a() { x.flush(); }", []),
  rs("G200: trait object reaches requirement rather than implementation", "trait Store { fn get(&self); }\nstruct A; impl Store for A { fn get(&self) {} }\nfn a(s: &dyn Store) { s.get(); }", ["Store::get"]),
  rs("G200: generic bound has no dispatched method edge", "trait Store { fn get(&self); }\nfn a<T: Store>(s: T) { s.get(); }", []),
  rs("G201: cfg variants leave several candidates and no edge", "#[cfg(unix)]\nfn h() {}\n#[cfg(windows)]\nfn h() {}\nfn a() { h(); }", []),
  rs("G202: bound non-call does not reach a function of that name", "fn h() {}\nfn g(n: i32) {}\nfn a() { let h = 1; g(h); }", ["g"]),
  rs("G202: bound call still reaches function", "fn h() {}\nfn a() { let h = 1; h(); }", ["h"]),
  rs("G203: a single macro gives an edge", "macro_rules! log { () => {} }\nfn a() { log!(); }", ["log"]),
  { name: "G203: same macro name in two files gives none", files: { [file]: "mod b; macro_rules! log { () => {} }\nfn a() { log!(); }", "app/src/b.rs": "macro_rules! log { () => {} }" }, from: `${file}#a`, targets: [] },
  { name: "G204: self method resolves across files", files: { [file]: "mod actions; mod state;", "app/src/actions.rs": "impl AppState { fn a(&self) { self.mark(); } }", "app/src/state.rs": "struct AppState; impl AppState { fn mark(&self) {} }" }, from: "app/src/actions.rs#AppState::a", targets: ["app/src/state.rs#AppState::mark"] },
  { name: "G205: Swift's namespace reaches another file", files: { "A.swift": "func a() { f() }", "B.swift": "func f() {}" }, from: "A.swift#a", targets: ["B.swift#f"] },
  ...["private", "fileprivate"].map(visibility => ({ name: `G205: ${visibility} Swift declaration is unreachable from another file`, files: { "A.swift": "func a() { f() }", "B.swift": `${visibility} func f() {}` }, from: "A.swift#a", targets: [] })),
  sw("G205: same-file private declaration remains reachable", "private func f() {}\nfunc a() { f() }", ["f"]),
  sw("G206: implicit self wins over a free function", "func join(_ id: Int) {}\nstruct Room { func join(_ id: Int) {}\nfunc a() { join(1) } }", ["Room.join(_:)"], "Room.a()"),
  sw("G206: missing member falls through to the free function", "func join(_ id: Int) {}\nstruct Room { func a() { join(1) } }", ["join"], "Room.a()"),
  sw("G207: inherited method is reached", "class A { func f() {} }\nclass B: A { func a() { f() } }", ["A.f()"], "B.a()"),
  sw("G207: protocol extension method reaches a conforming type", "protocol P {}\nextension P { func f() {} }\nstruct Room: P { func a() { f() } }", ["P.f()"], "Room.a()"),
  { name: "G208: same file free function wins", files: { "A.swift": "func f() {}\nfunc a() { f() }", "B.swift": "func f() {}" }, from: "A.swift#a", targets: ["A.swift#f"] },
  { name: "G208: other-file free functions are ambiguous", files: { "A.swift": "func f() {}", "B.swift": "func f() {}", "C.swift": "func a() { f() }" }, from: "C.swift#a", targets: [] },
  sw("G209: initializer labels give type plus matching init", "struct Room { init(id: Int) {} }\nfunc a() { Room(id: 1) }", ["Room", "Room.init(id:)"]),
  sw("G209: unmatched initializer labels give only type", 'struct Room { init(id: Int) {} }\nfunc a() { Room(name: "x") }', ["Room"]),
  sw("G210: nested type's bare name is visible inside its outer type", "struct Room { struct Kind {}\nfunc a() { Kind() } }", ["Room.Kind"], "Room.a()"),
  sw("G210: nested type's bare name is unavailable outside", "struct Room { struct Kind {} }\nfunc a() { Kind() }", []),
  ...[
    ["parameter", "func a(r: Room) { r.join(1) }"],
    ["annotated local", "func a() { let r: Room; r.join(1) }"],
    ["constructed local", "func a() { let r = Room(); r.join(1) }"],
    ["return type", "func make() -> Room { Room() }\nfunc a() { make().join(1) }"],
  ].map(([label, source]) => sw(`G211: ${label} receiver reaches method`, "struct Room { func join(_ id: Int) {} }\nstruct Call { func join(_ id: Int) {} }\n" + source, [])),
  sw("G211: property receiver reaches method", "struct Room { func join(_ id: Int) {} }\nstruct App { var room: Room\nfunc a() { room.join(1) } }", ["Room.join(_:)"], "App.a()"),
  ...[
    ["unlabelled", "r.toggle(c)", "Room.toggle(_:)"],
    ["named", "r.toggle(id: 1, route: route)", "Room.toggle(id:route:)"],
    ["wrong label", "r.toggle(x: 1)", ""],
  ].map(([label, call, target]) => sw(`G212: ${label} chooses only its matching member overload`, "struct Room { func toggle(_ c: C) {}\nfunc toggle(id: Int, route: R) {} }\nfunc a(r: Room) { " + call + " }", target ? [target] : [])),
  sw("G212: labels select overloads, defaults and trailing closure", "func toggle(_ c: C) {}\nfunc toggle(id: Int, route: R) {}\nfunc load(force: Bool = false) {}\nfunc run(_ body: () -> Void) {}\nfunc a() { toggle(c); toggle(id: 1, route: r); load(); run() {} }", ["toggle", "load", "run"]),
  sw("G212: wrong labels and missing parentheses give no call", "func toggle(_ c: C) {}\nfunc run(_ body: () -> Void) {}\nfunc a() { toggle(x: 1); run {} }", []),
  sw("G213: unknown receiver reaches sole method", "struct Room { func leave() {} }\nfunc a() { x.leave() }", ["Room.leave()"]),
  sw("G213: external typed receiver disables unknown receiver guess", "struct Room { func leave() {} }\nfunc external(x: External) { x.leave() }\nfunc a() { x.leave() }", []),
  sw("G214: several candidate methods give no edge", "struct Room { func leave() {} }\nstruct Call { func leave() {} }\nfunc a() { x.leave() }", []),
  sw("G215: local and closure parameter calls do not reach free functions", "func room() {}\nfunc f() {}\nfunc a() { let f = {}; f(); let c = { room in room() } }", []),
  sw("G216: protocol receiver reaches the requirement, not the witness", "protocol P { func join(_ id: Int) }\nstruct Room: P { func join(_ id: Int) {} }\nfunc a() { let p: P = Room(); p.join(1) }", ["Room", "P.join(_:)"]),
  { name: "G217: extension from another file resolves from a third file", files: { "Room.swift": "struct Room {}", "RoomLeave.swift": "extension Room { func leave() {} }", "A.swift": "func a(r: Room) { r.leave() }" }, from: "A.swift#a", targets: ["RoomLeave.swift#Room.leave()"] },
];

// These cases assert the named method edge, while the caller can additionally
// reference annotation, constructor or helper symbols described in other items.
export const METHOD_ONLY_CASES = new Set(MEMBER_CASES.filter(c => /^G197: typed |^G211: (parameter|annotated local|constructed local|return type)/.test(c.name)).map(c => c.name));
