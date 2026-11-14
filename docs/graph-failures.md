# Code graph: failure list

`memod graph`, `memod uses` and `memod path` answer questions from the
index: which file imports which, which file owns which topic, and which
symbol uses which. Each item
is a way the graph or a command can fail or give a wrong answer. An
independent author turns each item into a test. Each item names an input and
the result a user sees.

Terms: a repo is a git repo made with the test helpers, with the named files
committed unless an item says otherwise. "Edge `a -> b`" means the JSON of
`memod graph` holds an edge with `"kind": "imports"`, `"from": "file:a"` and
`"to": "file:b"`. "Lists `b` at 2" means `memod uses` prints the line `2  b`.

## Graph JSON

- G1. `memod graph` exits 0 and prints one JSON object with two keys,
  `nodes` and `edges`.
- G2. Each node has `id`, `kind` and `name`. A file node is
  `{ "id": "file:<path>", "kind": "file", "name": "<path>" }`; a topic node
  uses `topic:<slug>` and `"kind": "topic"`; a package node uses
  `package:<specifier>` and `"kind": "package"`; a symbol node is G61.
- G3. There is one file node per indexed file, tests included. A file that
  memod does not index (a `.json` file, a file in a copied app, a file
  ignored by `.gitignore`) has no node.
- G4. An `imports` edge has `from`, `to`, `specifier`, `line` (the import's
  line) and `typeOnly`. Every `from` and `to` is the id of a node in
  `nodes`.
- G5. An `owns` edge goes from a file to a topic and lists in `symbols` the
  symbols of that file that own the topic, in line order. Two symbols in one
  file that own one topic give one edge with both names. A `module:` header
  tag gives no `owns` edge and no topic node.
- G6. A topic node exists exactly when at least one `owns:` tag names it.
- G7. Two files that import the same package (`node:fs`) give one package
  node and one edge from each file.
- G8. An empty repo (no source file) prints `{ "nodes": [], "edges": [] }`
  in the JSON layout of `JSON.stringify(x, null, 2)`, and exits 0.

## Determinism

- G9. Two runs on the same repo print the same bytes.
- G10. The same files created in a different order (reverse the file map)
  print the same bytes.
- G11. Nodes are sorted by `id`. Edges are sorted by `kind` (`imports`
  before `owns`), then `from`, then `to`, then `line`, then `specifier`.
- G12. `memod uses` and `memod path` print the same bytes on two runs, and
  on the same files created in reverse order.

## Edges by language

- G13. TypeScript: `src/a.ts` with `import { b } from "./b.ts"` gives edge
  `src/a.ts -> src/b.ts` with `"typeOnly": false`. An import from
  `../x.ts` in `src/sub/d.ts` gives an edge to `src/x.ts`.
- G14. Type-only imports: `import type { T } from "./t.ts"` gives an edge
  with `"typeOnly": true`. `memod uses` and `memod path` follow it like any
  other edge (lint also counts it as a link).
- G15. Packages: `import fs from "node:fs"` gives a node `package:node:fs`
  and an edge to it. `memod uses` and `memod path` never list or pass
  through a package.
- G16. A relative import of a file that is not indexed (`./data.json`, a
  `.ts` file in a copied app) gives no edge and no node, also no package
  node.
- G17. Two imports of one file from one file (`import type` and a value
  import of `./t.ts`) give two edges, one per line; `memod uses` lists the
  importer once.
- G18. Rust: `src/a/b.rs` with `use crate::c::Thing;` and an indexed
  `src/c.rs` gives edge `src/a/b.rs -> src/c.rs`. With `src/c/mod.rs`
  instead, the edge goes to `src/c/mod.rs`. `use super::d::X;` links to
  `src/a/d.rs`; `use self::e::Y;` and `mod e;` link to `src/a/b/e.rs`.
- G19. Rust: an edge goes to every indexed file among the candidates that
  `importLinked` uses, so `use crate::c::Thing;` from `src/a/b.rs` also gives
  an edge to `src/lib.rs` when `src/lib.rs` is indexed. (Parked: this
  over-links the crate root; see "Open" below.)
- G20. Rust: `use std::fmt;`, `use serde::Serialize;` give package nodes
  `package:std::fmt` and `package:serde::Serialize`, never an edge to a file
  such as `src/std.rs`. A `crate::`, `self::` or `super::` path with no
  indexed candidate (`use crate::nope::Z;` with no `src/nope.rs` and no
  `src/lib.rs`) gives no edge and no package node.
- G21. Rust workspace: `crates/x/src/a.rs` with `use crate::b::T;` gives an
  edge to `crates/x/src/b.rs`, never to `src/b.rs` or `crates/y/src/b.rs`.
- G22. Elixir: `lib/router.ex` with `alias MyAppWeb.UserController` gives an
  edge to the `.ex` file that defines `defmodule MyAppWeb.UserController`,
  wherever it lives (`lib/my_app_web/controllers/user_controller.ex`). A
  module that two files define gives an edge to each. A module no indexed
  file defines (`Ecto.Query`) gives a package node. A `.ts` file never gets
  an edge from an Elixir module name.
- G23. Kotlin: `import com.example.ui.UserCard` gives an edge to the `.kt`
  file that declares `UserCard` in package `com.example.ui`; an import of a
  member (`com.example.theme.Colors.Primary`) links the file that declares
  `Colors`; `import com.example.theme.*` links each file that declares a
  name directly in that package. An external name
  (`kotlinx.coroutines.launch`) gives a package node.
- G24. Kotlin same-package use: `ui/Box.kt` (package `ui`) that calls
  `Dimens.Small` with no import, and `ui/Dimens.kt` (package `ui`) that
  declares `object Dimens`, give edge `ui/Box.kt -> ui/Dimens.kt` with
  `"samePackageUse": true` and no `line` key. A used name that no file
  declares gives no edge and no package node.
- G25. Zig: `const s = @import("store.zig");` in `src/main.zig` gives an
  edge to `src/store.zig`; `@import("../f.zig")` in `src/sub/e.zig` gives
  an edge to `src/f.zig`; `@import("std")` gives the package node
  `package:std`.
- G26. Swift: two `.swift` files never get an edge between them; Swift has
  no file imports.

## Self-imports and cycles

- G27. A file that imports itself (`src/a.ts` with `import { a } from "./a.ts"`) gets
  no edge to itself. `memod uses src/a.ts` does not list `src/a.ts`.
- G28. A Rust `self::` path never gives an edge from a file to itself, even
  though the file is one of its own candidates.
- G29. A cycle `a -> b -> c -> a`: `memod uses a` lists `c` at 1 and `b` at
  2, each once, and does not list `a`. The command ends.
- G30. A two-file cycle `a <-> b`: `memod path a b` prints `a`, `b`;
  `memod path b a` prints `b`, `a`.

## `memod uses`

- G31. For a file: the first line names the target and the count, as
  `3 files import src/c.ts: distance 1 imports it directly, distance n
  through n-1 other files`; with one dependent it says `1 file imports`.
  The second line is `distance  file`. Then one `<distance>  <file>` line
  per dependent. Exit 0.
- G32. The distance is the fewest import steps: a file that imports the
  target directly and also through another file is listed at 1.
- G33. Lines are sorted by distance, then by path.
- G34. Transitive: `a -> b -> c` gives, for `memod uses c`, `b` at 1 and
  `a` at 2.
- G35. A file that nothing imports: one line,
  `no indexed file imports <file>, directly or through other files`, and
  exit 0.
- G36. Run from the repo root, the target may be given as `src/a.ts`,
  `./src/a.ts`, or an absolute path inside the repo; the output names it as
  `src/a.ts`. Run from a subfolder, memod indexes that folder only and names
  every file relative to it, as each memod command does: in `src`,
  `memod uses a.ts` names the target `a.ts` and its dependents `b.ts`, not
  `src/b.ts`.
- G37. For a topic, given as `t` or `[[t]]`: the first line names the topic,
  its owner files and the count of other files, as `[[t]] is owned by
  src/a.ts, src/b.ts (distance 0); 2 more files import an owner: ...`;
  with one other file it says `1 more file imports an owner`. The
  owners are listed at distance 0; every other file at its fewest steps to
  the nearest owner. Exit 0.
- G38. A topic with several owners: a file that imports two owners is
  listed once, at the smaller distance. An owner that imports another owner
  stays at distance 0.
- G39. A topic with no owner (only a `module:` header names it, or no tag
  names it): exit 1 and stderr `memod: no indexed file or owned topic is
  named <arg>`. Nothing on stdout.
- G40. An unknown target (a misspelt path, a file that is not indexed, a
  package such as `node:fs`): exit 1 with the same message, naming the
  argument as given.
- G41. A name that is both an indexed file path and a topic is read as the
  file.
- G42. `memod uses` with no argument or two arguments prints usage and
  exits 2.

## `memod path`

- G43. `memod path a c` with `a -> b -> c` prints
  `2 import steps from a to c; each file imports the next:`, then `a`, `b`,
  `c`, one per line, and exits 0. With one step the first line says
  `1 import step`.
- G44. The chain is a shortest one: with `a -> c` and `a -> b -> c`, it is
  `a`, `c`.
- G45. Among shortest chains, the same files always give the same chain
  (G12).
- G46. Imports are followed only from importer to imported: with
  `a -> b`, `memod path b a` exits 1 with stderr
  `memod: b does not import a, directly or through other files; a imports b:
  run memod path a b`.
- G47. No chain either way: exit 1 with stderr
  `memod: a does not import b, directly or through other files`, nothing
  on stdout.
- G48. `memod path a a` prints `0 import steps from a to a; each file
  imports the next:` and `a`, and exits 0.
- G49. An unknown file at either end: exit 1 with stderr
  `memod: no indexed file is named <path>`; both unknown:
  `<from> or <to>`. A topic is not a valid end.
- G50. A chain may pass through a type-only edge and a Kotlin same-package
  use, never through a package.
- G51. `memod path` with fewer or more than two arguments prints usage and
  exits 2.

## Which files are indexed

- G52. An untracked source file (not `.gitignore`d) is indexed: it has a
  node, its imports give edges, and `uses` and `path` see it.
- G53. A file ignored by `.gitignore` has no node, and an import of it gives
  no edge.
- G54. A copied app (`"memod": { "copyOf": "..." }` in its `package.json`,
  tracked or untracked): its files have no nodes, an import of one of them
  from outside gives no edge, and `memod uses` on one of them exits 1.
- G55. A tracked file deleted from the worktree has no node.
- G56. A file that does not parse still has a node; its imports give what
  the reader returned.

## Behavior that must not change

- G57. `memod view` prints the same bytes as before this change for the
  same files: relative, Rust, Elixir, Kotlin and Zig imports, packages,
  type-only imports and a self-import included. A Kotlin same-package use
  still draws no connection in the view.
- G58. `importLinked` gives the same answers as before, in both argument
  orders, also for a Rust candidate that is not in the index.
- G59. `duplicate-owner` findings do not change: two files that own a topic
  and are linked by an import that `memod graph` shows as an edge give no
  finding; two files with no edge between them in either direction give one
  on each.
- G60. `memod graph`, `uses` and `path` append no event to the lint event
  log.

## Symbol edges

Terms: "Uses `a.ts#f -> b.ts#g`" means the JSON of `memod graph` holds an
edge `{ "kind": "uses", "from": "symbol:a.ts#f", "to": "symbol:b.ts#g",
"typeOnly": <bool> }`; "no uses edge" means no `uses` edge from that symbol.
Each item's files are TypeScript unless it says otherwise; `f` and `g` are
exported functions, and `src/b.ts` holds `export function g() {}`.

### Nodes and JSON

- G61. Every indexed symbol, in every language, has one node
  `{ "id": "symbol:<file>#<symbol>", "kind": "symbol", "name":
  "<file>#<symbol>" }`. Two declarations of one name in one file
  (`function h() {}` written twice, `var x; var x;`) give one node. Existing items
  G1 to G8 that list the nodes of a graph now also list these nodes; an empty
  repo still prints `{ "nodes": [], "edges": [] }`.
- G62. A `uses` edge has exactly the keys `kind`, `from`, `to` and
  `typeOnly`. Both ends are symbol nodes in `nodes`. Two references from one
  symbol to one symbol (`g(); g();`, or `g` through two import names) give one
  edge.
- G63. Edges sort as in G11: `imports`, then `owns`, then `uses`; within
  `uses`, by `from`, then `to`.

### Import forms

- G64. Named import: `src/a.ts` with `import { g } from "./b.ts"` and
  `export function f() { g(); }` gives uses `src/a.ts#f -> src/b.ts#g`,
  `"typeOnly": false`. An alias (`import { g as h }`, `h()`) gives the same
  edge.
- G65. Default import: `src/b.ts` with `export default function g() {}`
  and `src/a.ts` with `import x from "./b.ts"`, `f` calling `x()`, gives
  uses `src/a.ts#f -> src/b.ts#g`. The same holds for `export default class
  G {}`, for `function g() {}` plus `export default g;`, and for
  `export { g as default }`.
- G66. Namespace import: `import * as ns from "./b.ts"` and `f` calling
  `ns.g()` gives uses `src/a.ts#f -> src/b.ts#g`. A type through the
  namespace (`let x: ns.T`, with `export interface T {}` in `src/b.ts`) gives
  an edge to `src/b.ts#T`; JSX `<ns.Comp />` gives an edge to
  `src/b.ts#Comp`. `ns["g"]()` and `ns` passed as a value (`use(ns)`) give no
  uses edge.
- G67. JSX: `<Comp />` with `import { Comp } from "./b.ts"` gives an edge to
  `src/b.ts#Comp`. A lowercase tag (`<div />`) and an attribute name
  (`<Comp g={1} />`, with `g` imported) give no edge for the tag or the
  attribute name; `{g}` as an attribute value does.
- G68. Mixed import (`import x, { g } from "./b.ts"`): each binding gives its
  own edge.
- G69. A package import (`import { readFileSync } from "node:fs"`) gives no
  uses edge and no symbol node.
- G70. An import of an unindexed file (`./data.json`, a file in a copied
  app, `./b` written without its extension) gives no uses edge.
- G71. A dynamic `import("./b.ts")` and `require("./b.ts")` give no uses
  edge.

### Re-export chains

- G72. `src/index.ts` with `export { g } from "./b.ts"`, and `src/a.ts`
  with `import { g } from "./index.ts"`, give uses `src/a.ts#f ->
  src/b.ts#g`, never an edge to `src/index.ts`. A rename on the way
  (`export { g as h } from "./b.ts"`, `import { h }`) gives the same edge.
- G73. `export * from "./b.ts"` in `src/index.ts` gives the same edge as
  G72. A chain of three files (`a -> index -> mid -> b`, each `export *` or
  `export { g } from`) ends at `src/b.ts#g`.
- G74. An import binding exported again (`import { g } from "./b.ts";
  export { g };` or `export default g;` in `src/index.ts`) is followed like
  `export { g } from`.
- G75. A named export wins over `export *`: `src/index.ts` with
  `export * from "./b.ts"` and `export function g() {}` gives an edge to
  `src/index.ts#g`.
- G76. Two `export *` that both provide `g` from different files give no
  uses edge (ambiguous, as ES modules read it). Two `export *` that reach
  the same `src/b.ts#g` give the edge.
- G77. `export *` never passes `default`: `import x from "./index.ts"` with
  only `export * from "./b.ts"` in `src/index.ts` gives no edge, even when
  `src/b.ts` has a default export.
- G78. Cycles end: `src/x.ts` with `export * from "./y.ts"` and `src/y.ts`
  with `export * from "./x.ts"`, and an import of `g` from `./x.ts` that
  neither declares: no uses edge, and `memod graph` exits 0. The same with
  `export { g } from` in both directions. A cycle that also reaches
  `src/b.ts#g` through a third file gives that edge.
- G79. `export * as ns from "./b.ts"` imported as `import { ns }` and used
  as `ns.g()` gives no uses edge.

### Shadowing

Each item: `src/a.ts` imports `g` from `./b.ts`, and `f` holds the named
local `g`; the `g` the item uses refers to the local, so there is no uses
edge `src/a.ts#f -> src/b.ts#g`. A use of `g` outside that scope, in the
same `f`, still gives the edge.

- G80. Parameter: `function f(g) { g(); }`; also a destructured parameter
  (`function f({ g }) {}`), a default parameter (`f(g = 1)`) and an arrow
  parameter (`const f = (g) => g()`).
- G81. Block: `{ const g = 1; g; }`; `let`, `class g {}` and a function
  declaration `function g() {}` inside the block too. A `var g` anywhere in
  `f`, also after the use, hides `g` in all of `f`.
- G82. Catch: `try {} catch (g) { g; }`.
- G83. Loop: `for (const g of xs) g;`, `for (let g = 0; ...)`,
  `for (const g in o)`.
- G84. Nested function: `function f() { function inner(g) { g(); } }`
  gives no edge; `function f() { function g() {} g(); }` gives no edge to
  `src/b.ts#g`.
- G85. Class member: a method parameter (`class C { m(g) { g(); } }`) hides
  the import. A class field or method named `g` (`class C { g = 1; m() {
  return g; } }`) does not: the `g` in `m` is the import, so uses
  `src/a.ts#C -> src/b.ts#g`.
- G86. Names that are not references never give an edge: an object key
  (`{ g: 1 }`), a member after a dot (`x.g`), a type member key
  (`{ g: string }`), a label (`g: for (;;) break g;`), an enum member name.
  Shorthand `{ g }` is a use of `g` and gives the edge.
- G87. Type parameter: `function f<g>(x: g) {}` gives no edge for the type
  `g`. A type parameter hides only a type: `function f<T>() { T(); }` with
  `import { T } from "./b.ts"` (a function) gives the edge. A value
  parameter hides only a value: `function f(T: number): T` with
  `import { type T }` gives the edge to the type.
- G88. `infer` and mapped-type names: `type F<X> = X extends Array<infer g>
  ? g : never` and `type M = { [g in K]: g }` give no edge to `g`.

### Self, mutual and type-only use

- G89. A symbol that uses itself (`function g() { g(); }` in `src/b.ts`)
  gives no uses edge to itself, and `memod uses src/b.ts:g` does not list
  `src/b.ts:g`.
- G90. Mutual use in one file (`function p() { q(); }`, `function q() {
  p(); }`) gives uses `p -> q` and `q -> p`. `memod uses <file>:p` lists `q`
  at 1, once, and ends.
- G91. Mutual use across files (`a.ts#f` uses `b.ts#g` and `b.ts#g` uses
  `a.ts#f`) gives both edges; `memod uses src/a.ts:f` lists `src/b.ts:g` at
  1.
- G92. Type-only: `import type { T }` and `f(x: T)` gives `"typeOnly":
  true`. `import { type T }` the same. A value import used only in types
  (`let x: G`, `typeof g`, `x as G`, `implements G`) gives `"typeOnly":
  true`. One value use anywhere in the symbol (`g()`, `new G()`,
  `extends G`) makes it `false`.
- G93. A use inside the symbol's own type annotations counts as type-only:
  `export const f: T = g` gives `T` type-only and `g` not.

### Declarations

- G94. A name both imported and declared at top level (`import { g } from
  "./b.ts"; function g() {}`, a TypeScript error): uses of `g` go to the
  local `src/a.ts#g`, never to `src/b.ts#g`.
- G95. A use of a top-level symbol of the same file gives an edge inside
  the file: `function f() { h(); } function h() {}` gives uses
  `src/a.ts#f -> src/a.ts#h`, exported or not. A class, interface, type
  alias, enum and variable are targets as well as functions.
- G96. Several declarators: `const p = g, q = 1;` gives uses
  `src/a.ts#p -> src/b.ts#g` and no edge from `src/a.ts#q`.
- G97. Destructured top-level declaration: `export const { g2 } = obj;` is
  not a symbol (as before this step). A use of `g2` from another symbol gives
  no edge, and `g` used in its initializer gives no edge.
- G98. `export default` of an expression (`export default 3 + g;`,
  `export default () => g()`, `export default class {}`) is not a symbol: an
  import of that default gives no edge, and the uses inside it give none.
- G99. Code outside every symbol (a top-level call `f();`, a top-level
  `if`) gives no edge.
- G100. A call on a value gives no edge to the method: `const c = new
  Client(); c.send();` inside `f` gives an edge to `Client`, none to
  `Client#send` or any `send`.
- G101. Methods are not symbols: a use inside a class method is a use by
  the class (`class C { m() { g(); } }` gives `src/a.ts#C -> src/b.ts#g`).

### `memod uses <file>:<symbol>`

- G102. `memod uses src/b.ts:g` with users `src/a.ts#f` (direct) and
  `src/c.ts#k` (k uses f) prints `2 symbols use src/b.ts:g: distance 1 uses
  it directly, distance n through n-1 other symbols`, then `distance
  symbol`, then `1  src/a.ts:f` and `2  src/c.ts:k`, and exits 0. With one
  user: `1 symbol uses ...`. Lines sort by distance, then name.
- G103. No user: one line, `no indexed symbol uses src/b.ts:g, directly or
  through other symbols`, exit 0.
- G104. Unknown symbol in an indexed file: `memod uses src/b.ts:nope` exits
  1 with stderr `memod: no indexed symbol is named src/b.ts:nope`. A
  destructured name or a method name is unknown the same way.
- G105. Symbol in a language without symbol edges: `memod uses
  src/lib.kt:parse`, and the same for Elixir and Zig symbols, exits 1 with
  stderr `memod: src/lib.kt:parse is in a language without symbol edges:
  only TypeScript, JavaScript, Rust and Swift have them; memod uses
  src/lib.kt lists the files that import it`. JavaScript files (`.js`,
  `.mjs`, `.cjs`, `.jsx`) get symbol edges like TypeScript. A Rust or Swift
  symbol with no user prints G103's line and exits 0 (ADR 0005).
- G106. The argument is read as `memod history` reads it: split at the
  first colon that follows a source file extension (`.ts:`, `.rs:`,
  `.swift:`), unless the whole argument is an existing path. `./src/b.ts:g` and an
  absolute path `<repo>/src/b.ts:g` name the same symbol, printed as
  `src/b.ts:g`.
- G107. The split is used only when the part before the colon is an indexed
  file; else the whole argument is a file or topic (G39, G40). So
  `memod uses node:fs` still prints `memod: no indexed file or owned topic
  is named node:fs`, and a Windows-style path `C:\src\b.ts` prints `memod:
  no indexed file or owned topic is named C:\src\b.ts`, both exit 1.
- G108. A file whose name holds a colon and exists on disk
  (`src/odd:g.ts`) is read as that file, not as symbol `g.ts` of
  `src/odd`. A symbol named like a file (`export const index = 1` in
  `src/b.ts`) is reached with `memod uses src/b.ts:index`.
- G109. `memod uses <file>` and `memod uses <topic>` are unchanged:
  symbol edges never add a file to their output.
- G110. `memod path` stays file-level: a symbol argument (`src/a.ts:f`) is
  an unknown file (G49).

### Determinism, cache and lint

- G111. G9 and G10 hold with symbol edges: the same files, created in
  reverse order and with imports in another order on the same line, print
  the same `memod graph` and `memod uses <file>:<symbol>` bytes. A moved
  declaration moves its `line` and `endLine` (G222), so a file whose
  declarations are reordered prints different bytes; keep each declaration
  on its line, or compare the graphs without the two range fields.
- G112. An index cache written before this step (another `parserId`) is not
  reused: after upgrading, the first `memod graph` shows the uses edges
  without a cache reset.
- G113. A file edited after a lint run: the cached records of every other
  file stay right. `src/b.ts` renames `g` to `g2` and nothing else changes;
  `memod graph` then shows no edge to `src/b.ts#g` and no symbol node for it.
- G114. Lint findings and `memod view` output do not change for the same
  files (G57, G59): references never link files for `duplicate-owner`.
- G115. A file that does not parse gives the symbols and refs of the tree
  the parser recovers, which may be none (`export function bad( { g(`), and
  `memod graph` and `memod uses` exit 0 or 1 as for any file, never crash.

## Intent and history

Terms: "Decided `s -> d`" means the JSON of `memod graph` holds an edge
`{ "kind": "decided", "from": "symbol:<s>", "to": "<d>" }`, and likewise for
`verified` and `premise`; a header tag has `"from": "file:<path>"`. "Changes
`c -> x`" means the JSON of `memod graph --history` holds
`{ "kind": "changes", "from": "commit:<full sha of c>", "to": "<x>" }`.
`hash(t)` is the first 16 hex digits of the SHA-256 of the UTF-8 text `t`.
Files are TypeScript unless an item says otherwise, and committed one commit
per step in the order an item gives.

### Intent nodes and edges

- G116. A symbol `src/a.ts#f` whose doc comment holds
  `decided: one turn at a time because the model bills per turn` gives the
  node `{ "id": "decision:<hash(\"one turn at a time because the model bills
  per turn\")>", "kind": "decision", "name": "one turn at a time because the
  model bills per turn", "what": "one turn at a time", "because": "the model
  bills per turn" }` and the edge decided `src/a.ts#f -> decision:...`, with
  exactly the keys `kind`, `from` and `to`.
- G117. A file header (`module: [[x-y]]` with
  `decided: pure because tests need no fs`) gives a decided edge from
  `file:src/a.ts`, not from a symbol. A first doc comment without `module:`
  is the doc comment of the symbol below it, so its `decided` gives an edge
  from that symbol.
- G118. Two `decided` lines on one symbol give two decision nodes and two
  edges from that symbol.
- G119. The same `decided` text on `src/a.ts#f` and `src/b.ts#g` gives one
  decision node and two edges to it. The same text written twice on one
  symbol gives one edge. Text that differs only in case or spacing gives two
  nodes.
- G120. `decided: a because b because c` gives `what` `a` and `because`
  `b because c`: the first ` because ` splits.
- G121. `verified: some-check` on a symbol gives the node
  `{ "id": "check:some-check", "kind": "check", "name": "some-check" }` and
  the edge verified `<symbol> -> check:some-check`, whether
  `memod.checks.json` lists the check, does not list it, is missing, or is
  not valid JSON; in every case `memod graph` exits 0 and prints the same
  bytes. Two symbols with one check give one check node.
- G122. `premise: 1234+1` on a symbol gives the node
  `{ "id": "memo:1234+1", "kind": "memo", "name": "1234+1" }` and the edge
  premise `<symbol> -> memo:1234+1`; on a file header, the edge goes from
  the file. Two carriers of one memo give one memo node.
- G123. `pre:`, `post:`, `module:`, `boundary:` and `imports:` lines give no
  node and no edge. `owns:` gives only its `owns` edge (G5) and topic node.
  Prose lines (`Note: ...`) give nothing.
- G124. A malformed tag (`decided: no reason given`, `premise: abc`,
  `verified: Not_A_Name`) in a comment that also holds a valid
  `premise: 1234+1`: that comment gives no intent edge at all, the graph
  exits 0, and lint reports one `malformed-tag`.
- G125. Each language's doc-comment form gives the decided edge, from the
  symbol and from the file header: TypeScript and Kotlin `/** */`, Rust and
  Zig `///` on a symbol and leading `//!` lines for the header, Swift `///`
  (header: the first `///` run with `module:`), Elixir `@doc` or `#` lines
  above a `def` or `defp`, and `@moduledoc` of the first module. The edge's
  `from` is the symbol node id G61 gives for that language.
- G126. Tags in a file memod does not index (a copied app, a `.gitignore`d
  file, a `.exs` file) give no node and no edge.
- G127. Edges sort by kind as strings: `changes`, `decided`, `imports`,
  `owns`, `premise`, `uses`, `verified`; then by `from`, then `to`. Nodes
  sort by id, so `check:`, `commit:`, `decision:`, `file:`, `memo:`,
  `package:`, `symbol:`, `topic:`.
- G128. Intent tags change no `memod uses`, `memod path` or `memod view`
  output: the same files with and without the `decided`, `verified` and
  `premise` lines (and their checks listed) print the same bytes for those
  commands. Lint prints the same bytes with and without the `decided` and
  `premise` lines (no memo changed). The `verified` line changes lint by
  ADR 0001: with `memod.checks.json` recording `src/a.ts#f` at its current
  hash, the tagged file gives no finding, and the untagged file gives
  `stale-verification` at `src/a.ts:1` (`f is recorded for some-check but is
  gone or has no \`verified: some-check\` tag`), because a recorded symbol
  that lost its tag is a finding.
- G129. `memod graph` without `--history` reads no git history: a `git` on
  `PATH` that records its arguments shows no `log` call, the output has no
  `commit` node and no `changes` edge, and an empty commit
  (`git commit --allow-empty`) does not change its bytes.

### `memod graph --history`

- G130. `--history` exits 0 and prints every node and edge of `memod graph`;
  dropping its `commit` nodes and `changes` edges leaves the same JSON value
  as `memod graph`. Every `changes` edge has exactly the keys `kind`, `from`
  and `to`, and both ends are nodes in the output.
- G131. A commit node is `{ "id": "commit:<sha>", "kind": "commit", "name":
  "<sha>", "date": "<git log -1 --format=%aI sha>", "subject": "<git log -1
  --format=%s sha>" }` with the full 40-hex id. There is one per commit
  reachable from `HEAD` (`git rev-list HEAD`), also a commit that touches no
  indexed file.
- G132. Only code: `src/a.ts` holds `f` and then `g`; a commit changes a line
  inside the body of `g` only. Changes `c -> file:src/a.ts` and
  `c -> symbol:src/a.ts#g`, and no edge from `c` to `src/a.ts#f`.
- G133. Only tags: a commit adds `decided: x because y` to the doc comment of
  `g` in G132's file. Changes `c -> symbol:src/a.ts#g` and
  `c -> file:src/a.ts`; no edge to `src/a.ts#f`: the code hash of `f` and
  of `g` is unchanged.
- G134. Only a doc comment: a commit edits a prose line of the doc comment of
  `g` and no tag. Changes `c -> file:src/a.ts`, and no edge from `c` to
  `src/a.ts#g`; no edge to `src/a.ts#f` either. When `g` is the first
  symbol of the file, no symbol edge at all.
- G135. `memod history src/a.ts:g` and `--history` agree: the commits
  `memod history` lists for `g` (worktree line excluded) are exactly the
  commits with a changes edge to `symbol:src/a.ts#g`.
- G136. Renamed file: commit 1 adds `src/a.ts` with `f`; commit 2 changes
  `f`; commit 3 is `git mv src/a.ts src/b.ts`. Commits 1 and 2 have changes
  edges to `file:src/b.ts` and to `symbol:src/b.ts#f`; no node
  `file:src/a.ts` exists.
- G137. Renamed symbol: commit 1 adds `f` owning `[[x-y]]` with a `decided`
  tag; commit 2 renames it `h`, still owning `[[x-y]]`. Commit 1 has a
  changes edge to `symbol:src/a.ts#h` (the tag timeline follows the rename);
  there is no node `symbol:src/a.ts#f`.
- G138. Deleted symbol: commit 1 adds `f` and `g`, commit 2 changes `g`,
  commit 3 deletes `g`. No node `symbol:src/a.ts#g` and no edge to it;
  commit 3 has a changes edge to `file:src/a.ts`.
- G139. Deleted file: commits that touched only `src/old.ts`, since deleted,
  are commit nodes with no changes edge.
- G140. Merge commit: a branch commit changes `g`, and `main` merges it with
  `--no-ff` and no conflict. The branch commit has the changes edges to
  `src/a.ts` and `g`; the merge commit is a node with no changes edge. This
  holds when the first commit, the branch commit and the merge are made in
  the same second: a commit is never read before its parent.
- G141. First commit: it adds `src/a.ts` with `f` (tagged) and `g`
  (untagged). It has changes edges to `file:src/a.ts`, `src/a.ts#f` and
  `src/a.ts#g`.
- G142. A repo with no commits: `--history` exits 0 and prints the same
  bytes as `memod graph`.
- G143. A shallow clone (`git clone --depth 2`): commit nodes only for the
  two commits present; the oldest acts as the first commit (G141) and has
  changes edges to every indexed file and symbol it holds.
- G144. Untracked file `src/new.ts` (not ignored): it has its file and
  symbol nodes, no changes edge reaches them, and the run exits 0.
- G145. Copied app: a commit that touched only files of a copied app is a
  commit node with no changes edge, and no node of the copy exists.
- G146. Non-source file: a commit that touched only `README.md` is a commit
  node with no changes edge.
- G147. Uncommitted edits: a change to `g` in the worktree adds no node and
  no edge: no `commit:worktree` node, and the edges of the committed history
  are unchanged.
- G148. Determinism: two runs of `memod graph --history` print the same
  bytes; so do two runs of `memod graph`. A second clone of the same repo
  (same commits) prints the same `--history` bytes. G10 still holds for
  `memod graph` with intent tags.

### Code changes by code hash (ADR 0004)

Terms: "`h` lists `c`" means `memod history src/a.ts:h` prints a line for
commit `c` (its date and 7-hex id). A code change of `h` in `c` gives both a
changes edge `c -> symbol:src/a.ts#h` and that line, by one rule (G135).

- G149. Every symbol record of every language carries `codeHash`, 16
  lowercase hex digits, tagged or not. For a TypeScript symbol it is
  `hash(t)` of the statement text from the first token after the doc comment
  to the statement's end. The hash of a `verified` symbol is the value it had
  before this change, so `memod lint` on this repo reports no
  `stale-verification`.
- G150. First appearance: commit 1 adds `f`; commit 2 adds `g` (untagged)
  below it. Commit 2 changes `g` (it added the code) and not `f`. A symbol
  added with no tags is listed for the commit that added it.
- G151. Deletion: commit 1 adds `f` and `g`; commit 2 deletes `g`.
  `memod history src/a.ts:g` lists commit 2 (it removed the code) and
  commit 1. The graph has no node `g` (G138), and commit 2 has no edge to
  `f`.
- G152. File rename, code unchanged: commit 1 adds `src/a.ts` with `f`;
  commit 2 is `git mv src/a.ts src/b.ts`. Commit 2 has a changes edge to
  `file:src/b.ts` and none to `symbol:src/b.ts#f`. A commit that renames the
  file and changes `f` in one step has both edges.
- G153. Symbol rename without a shared `owns` topic: commit 2 renames
  untagged `f` to `h` with the same body. Commit 2 changes `h` (it added `h`);
  commit 1 has no edge to `h`, and `memod history src/a.ts:h` lists only
  commit 2. With a shared `owns` topic, G137 holds.
- G154. Doc-comment-only edit, each language: a commit that edits only prose
  in the doc comment of the second symbol (TypeScript and Kotlin `/** */`,
  Rust, Swift and Zig `///`, Elixir `@doc` and `#` lines) gives a changes
  edge to the file and none to any symbol. An edit of a Rust `#[...]` or
  Swift `@...` attribute line above the declaration is not in the hash
  either.
- G155. Whitespace: a commit that changes the indentation of one line inside
  `g`'s body changes `g`. A commit that adds or removes blank lines between
  `f` and `g` changes neither.
- G156. Sibling unchanged, each language: `f` then `g` in one file; a commit
  changes one line of `g`'s body. Changes `c -> <file>` and `c -> <g>`, and
  no edge to `f`, in TypeScript, Kotlin, Rust, Swift, Zig and Elixir (an
  indented `def` inside `defmodule`).
- G157. Names git's function finder got wrong: `export const MEMOD_MAIN =
  "main";` above `export function main()`, and a commit that changes `main`'s
  body: the commit changes `main`, not `MEMOD_MAIN`. A function named `y$`
  whose body changes is changed. `memod history bench/recall.ts:main` in this
  repo lists commit `b28dec9`.
- G158. Elixir clauses: a function with two clauses (`def f(0)`, `def f(n)`);
  a commit that changes only the second clause changes `f`. A commit that
  adds a clause changes `f`.
- G159. TypeScript shared statements and overloads: in
  `export const a = 1, b = 2;`, changing `a` changes `a` and `b` (they share
  the statement's hash). The reader records only the implementation of an
  overloaded function, so a commit that changes only an overload signature
  (`export function f(a: number): void;`) changes no symbol (see Open).
- G160. Concurrent branches: from commit 1 (`f`, `g`), a branch commit
  changes only `g`, a later commit on `main` changes only `f`, and `main`
  merges the branch with no conflict. The `main` commit changes `f` and not
  `g`; the branch commit changes `g` and not `f`; the merge has no changes
  edge.
- G161. Merge that changes code: two branches change `g` differently and the
  merge resolves the conflict with a third body. The merge changes `g` (its
  hash differs from both parents) and the file (its dense combined diff has
  a hunk): it has changes edges to `file:src/a.ts` and `src/a.ts#g`, and
  `memod history src/a.ts:g` lists it (ADR 0004, amendment 2).
- G162. Worktree: `memod history src/a.ts:g` with an uncommitted change to
  `g`'s body lists a `worktree` line; with an uncommitted change to `f`
  only, `memod history src/a.ts:g` lists no `worktree` line. For an
  untracked file every symbol lists a `worktree` line. `memod history
  src/a.ts` (no symbol) lists a `worktree` line for any uncommitted edit of
  the file, also one that changes no tag.
- G163. Zig ends: `pub fn f() u8 { return "}".len; }`, `const S = struct {
  x: u8 };` and `extern fn e() void;`: a change inside the string, the struct
  body or the `extern` line changes only that symbol; a change to a
  following `test "..." { }` block changes no symbol.
- G164. Index cache: a cache written before ADR 0004 (records without
  `codeHash`) is not reused: `memod lint` after the upgrade reparses every
  file, and `memod graph --history` still gives G132's edges.

### Tag changes by parent (ADR 0004, amendment)

Terms as above. A tag change of `h` in `c` gives the changes edge
`c -> symbol:src/a.ts#h` and a tag line under `c` in `memod history
src/a.ts:h`, by the rule of G135.

- G165. Linear history: commit 1 adds `f` and `g`; commit 2 adds
  `decided: x because y` to `f`; commit 3 adds it to `g`. Commit 2 changes
  `f` and not `g`; commit 3 changes `g` and not `f`; `memod history
  src/a.ts:g` lists commits 1 and 3, and under 3 the line
  `g  + decided: x because y`.
- G166. Concurrent branches, tag on one side: from commit 1 (`f`, `g`), a
  branch commit adds `decided: x because y` to `g`, a later commit on `main`
  changes only `f`'s body, and `main` merges the branch with no conflict.
  The `main` commit changes `f` and not `g`, and `memod history src/a.ts:g`
  lists no tag line under it; the branch commit changes `g` and lists
  `g  + decided: x because y`; the merge has no changes edge. `memod history
  src/a.ts:g` right after the merge, with a clean worktree, lists no
  `worktree` line.
- G167. A merge that brings a tag: in G166, the merge takes `g`'s tags from
  the branch unchanged, so it changes no tag. Two branches that tag
  different symbols merge with no tag change either. A merge that resolves
  a tag conflict with a third tag (`main` adds `decided: p because q` to `g`,
  the branch `decided: x because y`, the merge keeps `decided: m because n`)
  differs from both parents: it changes `g`, and the tag lines are the
  difference from its first parent (`+ decided: m because n`,
  `- decided: p because q`). `memod history src/a.ts:g` lists that merge
  with those lines, and it has changes edges to `src/a.ts#g` and the file
  (G161).
- G168. Root commit with tags: a first commit that adds `g` with
  `decided: x because y` lists `g  + decided: x because y` under it; so does
  the oldest commit of a shallow clone (G143).
- G169. Tag removed on a branch: from commit 1 (`g` with
  `decided: x because y`), a branch commit removes the tag, `main` changes
  only `f`'s body, and `main` merges the branch. The branch commit lists
  `g  - decided: x because y`; the `main` commit has no edge to `g` and no
  tag line for it; the merge has no changes edge.
- G170. Rename on a branch: from commit 1 (`a` owning `[[x-y]]`, and `g`),
  a branch renames `a` to `b`, still owning `[[x-y]]`, while `main` changes
  only `g`; `main` merges. `memod history src/a.ts:b` lists commit 1 and the
  branch commit (`b (was a)  renamed`), not the `main` commit.

### Merges and renames by parent (ADR 0004, amendment 2)

Terms as above. Each item merges a branch `feature` into `main` with
`--no-ff`; "the merge" is that commit.

- G175. Merge with a third body: from commit 1 (`f`, `g`), `feature` sets
  `g`'s value to 2, `main` to 3, and the merge resolves the conflict with 9.
  The merge has changes edges to `file:src/a.ts` and `src/a.ts#g` and none
  to `f`; `memod history src/a.ts:g` lists commit 1, both branch commits and
  the merge.
- G176. Merge that only brings a tag: `feature` adds `decided: x because y`
  to `g`, `main` changes only another file, and the merge takes `src/a.ts`
  from `feature` unchanged. The merge has no changes edge; `memod history
  src/a.ts:g` lists commit 1 and the `feature` commit, which has the line
  `g  + decided: x because y`.
- G177. Clean merge: `feature` changes `g`'s body, `main` changes `f`'s
  body, and the merge joins both with no conflict. The merge's file differs
  from both parents but its dense combined diff has no hunk, so it has no
  changes edge, not even to the file; the `feature` commit changes `g` and
  the `main` commit changes `f`.
- G178. Rename seen under two names: from commit 1 (`src/a.ts` with `a`
  owning `[[x-y]]`, `g`, `h`, `i`), `feature` moves the file to `src/b.ts`
  and renames `a` to `b`, `main` changes `g`'s body in `src/a.ts`, and the
  merge yields `src/b.ts` with both changes. The `main` commit has changes
  edges to `file:src/b.ts` and `src/b.ts#g`; the `feature` commit to
  `file:src/b.ts` and `src/b.ts#b`; commit 1 to every symbol; the merge
  none. `memod history src/b.ts:b` lists commit 1 and the `feature` commit
  (`b (was a)  renamed`); `memod history src/b.ts:g` lists commit 1 and the
  `main` commit.
- G179. Two rename candidates: commit 1 holds `a` and `c`, both owning
  `[[x-y]]`; commit 2 renames them `b` and `d`. No rename is followed:
  commit 2 adds `b` and `d` (changes edges to both), commit 1 has no edge to
  either, and `memod history src/a.ts:b` lists only commit 2, with
  `b  + owns: [[x-y]]`.
- G237. Merge whose tree is the tree of every parent: from commit 1 (`f`,
  `g`), `feature` and `main` each set `g`'s value to 2, and the merge joins
  them. Git prints that merge's header once, with no `(from <parent>)` part.
  `memod graph --history` exits 0 and the merge has no changes edge. The
  `main` commit has changes edges to `file:src/a.ts` and `src/a.ts#g`; the
  `feature` commit has none, because only the first parent is followed, as
  `git log -- <path>` follows one of several parents that have the merge's
  file. `memod history src/a.ts:g` lists commit 1 and the `main` commit.

### Reading the versions of a file (ADR 0004)

`memod graph --history` and `memod history` read every version of a file
from git, with `git cat-file`. `src/a.ts` holds `g`, which owns `[[x-g]]`.

- G238. Versions that pass 1 GiB together: 300 commits on the root each add
  one file that memod does not index, so each holds the root's 4 MiB version
  of `src/a.ts`; one commit merges all 300 and changes `g`'s body. The root
  and the merge together name that version 301 times, more than 1 GiB.
  `memod graph --history` exits 0 with nothing on stderr. The root and the
  merge each have changes edges to `file:src/a.ts` and `src/a.ts#g`; a
  parent of the merge has none. `memod history src/a.ts:g` lists the root
  and the merge.
- G239. One read per version: in a history of 6 commits that each change
  `g`'s body, memod gives `git cat-file --batch` each blob id of `src/a.ts`
  once: 6 distinct ids in all its calls for that file, and none twice.
- G240. More versions than one call reads: 70 commits; commit k (1 to 70)
  holds `src/a.ts` with `g` tagged `decided: v<k> because x`. One
  `git cat-file --batch` call reads at most 64 objects, so the versions span
  two calls. `memod history src/a.ts:g` lists 70 commits; the block of
  commit k has the line `g  + decided: v<k> because x` and, for k above 1,
  `g  - decided: v<k-1> because x`. The block of commit 1 also has
  `g  + owns: [[x-g]]`, because the first version adds every tag. No block
  has another tag line. In
  `memod graph --history`, every one of the 70 commits has changes edges to
  `file:src/a.ts` and `src/a.ts#g`.
- G241. A repeated version: commit 1 holds `g` with body 1, commit 2 body 2,
  commit 3 body 1 again (the blob of commit 1). `memod history src/a.ts:g`
  lists all three commits, and `memod graph --history` gives each a changes
  edge to `src/a.ts#g`.

### Zig `verified:` (ADR 0001, amendment)

A Zig file `src/ledger.zig` holds `pub fn balance() u8 { return 1; }` with
`/// owns: [[x-balance]]` and `/// verified: ledger-proof` above it, and
`memod.checks.json` lists `ledger-proof` with an empty `covered` map.

- G171. Listed check: `memod lint` reports one `stale-verification` for
  `balance` ("is not recorded for the last passing run of ledger-proof") and
  no `malformed-tag`. `memod verify ledger-proof` exits 0 and records
  `src/ledger.zig#balance` with its `codeHash`; then lint reports nothing for
  it. `memod graph` has the edge verified `src/ledger.zig#balance ->
  check:ledger-proof`, as before this change.
- G172. Unlisted check: `/// verified: unknown-proof` gives one
  `malformed-tag` ("verified: names unknown-proof, which memod.checks.json
  does not hold"), the same finding as in TypeScript, and no
  "not supported in Zig" finding. A Zig comment with `verified: some-check`
  and `premise: 1234+1` keeps both tags: the graph has the check and memo
  nodes and both edges (G124 holds only for a tag that is malformed in every
  language).
- G173. Code change after verify: after G171's `memod verify`, a change of
  `return 1` to `return 3` gives a `stale-verification` ("changed since the
  last passing run of ledger-proof").
- G174. Doc-comment-only change: after G171's `memod verify`, adding
  `/// post: returns one` above `balance` gives no `stale-verification`.

## Rust and Swift symbol edges (ADR 0005)

Rust items: "edge `f -> g`" means a `uses` edge from `symbol:<file>#f` to
`symbol:<file>#g`, with `"typeOnly": false`. Rust repos have a crate in
`app/` (`app/src/lib.rs`), unless an item says otherwise.

### Members in the graph

- G180. Every member is a symbol node: `impl Store { fn get(&self) {} }`
  in `app/src/store.rs` gives `symbol:app/src/store.rs#Store::get`; Swift
  `struct Room { func join(_ id: Int) {} }` gives
  `symbol:Room.swift#Room.join(_:)`.
- G181. A member's tags give edges like a symbol's: `/// decided: a
  because b` above a method gives a `decided` edge from the member;
  `/// owns: [[x-y]]` gives an `owns` edge from its file, though lint and
  `memod topics` ignore it.
- G182. `memod uses 'app/src/store.rs:Store::get'` and `memod uses
  'Room.swift:Room.join(_:)'` list the symbols that use them, with distance;
  `memod uses 'app/src/store.rs:Store::nope'` exits 1 (G104).
- G183. `memod history 'app/src/store.rs:<Config as Default>::default'`
  reads the symbol `<Config as Default>::default`.
- G184. `memod path` and `memod uses <file>` are unchanged: member and
  symbol edges add no file edge.

### Rust lookup

- G185. Function body first: `fn a() { fn h() {} h(); }` and a module
  `fn h()`: `a` has no edge to the module `h` (the inner `h` counts for `a`,
  so no edge at all).
- G186. Module: `fn a() { h(); }` with `fn h()` in the same file: edge
  `a -> h`. With no `h` anywhere: no edge.
- G187. `use` entry: `use crate::store::get; fn a() { get(); }`, with
  `mod store;` in `lib.rs` and `pub fn get()` in `app/src/store.rs`: edge to
  `app/src/store.rs#get`. `use std::fs::read; read()`: no edge.
- G188. Alias: `use crate::store::get as fetch; fetch()`: edge to `get`.
  Calling `get()` with no `use`: no edge.
- G189. Glob: `use crate::store::*; get()`: edge. Two globs that both bring
  a `get` from two modules: no edge.
- G190. Re-export: `lib.rs` has `pub use store::get;`; `use crate::get;
  get()` in another module gives an edge to `app/src/store.rs#get`.
- G191. `mod x;` file: `mod store;` in `lib.rs` finds `store.rs` and
  `store/mod.rs`; `mod store;` in `app/src/net.rs` finds
  `app/src/net/store.rs`; `crate::store::get()`, `self::store::get()` (in
  `lib.rs`) and `super::store::get()` (in `app/src/net.rs`) give an edge. A
  `mod gone;` with no file gives none.
- G192. Crate name: `use app::store::get` in `tool/src/main.rs` gives an
  edge to `app/src/store.rs#get`; `app-x/src/lib.rs` is crate `app_x`. A
  crate whose `lib.rs` is `src/lib.rs` at the repository root has no name,
  so `use <name>::f` gives no edge (known limit).
- G193. Path through a type: `Store::new()` gives an edge to the type
  `Store` and to the member `Store::new`; `Store::nope()` gives only the
  edge to `Store`.

### Rust methods

- G194. `self.put()` in `impl Store` goes to `Store::put`; `Self::new()`
  too. With no `put` in any `impl Store`: no edge.
- G195. Inherent first: `impl A { fn run(&self) }` and `impl T for A {
  fn run(&self) }`: `a.run()` with `a: A` goes to `A::run`, not
  `<A as T>::run`. With only the trait impl, to `<A as T>::run`.
- G196. Trait default: `trait T { fn d(&self) {} }`, `impl T for A {}`,
  `a.d()` with `a: A` goes to `T::d`.
- G197. Receiver typing, each a positive case: a parameter `s: &Store`; an
  annotated `let s: Store`; `let s = Store::new();` (returns `Self`);
  `let s = load()?;` where `fn load() -> Result<Store>`; `make().unwrap()`
  where `fn make() -> Option<Store>`; `m.lock().unwrap()` with
  `m: Mutex<Store>`; `a: Arc<Store>`; a field `self.store.get()` with
  `struct App { store: Store }`; each `.get()` goes to `Store::get`.
- G198. Receiver typing, negative: a closure parameter `|s| s.get()` with
  `get` in `impl Store` and `impl Cache` gives no edge; with `get` in one
  `impl` only it gives the edge by G199.
- G199. Unknown receiver: `x.flush()` whose type the text does not state
  goes to the only method named `flush`. When some other call has
  `v.flush()` with `v: Vec<u8>` (no indexed `Vec`), no `flush` call of
  unknown type gives an edge.
- G200. Trait object and generic: `fn f(s: &dyn Store) { s.get() }`
  goes to the trait's declaration `Store::get`, never to an
  implementation; `fn f<T: Store>(s: T) { s.get() }` gives no edge (known
  limit).
- G201. `#[cfg]` variants: two `fn h` under `#[cfg(unix)]` and
  `#[cfg(windows)]`: `h()` has two candidates and gives no edge.
- G202. A lone name that is not a call and that the code binds (`let h =
  1; g(h)`) gives no edge to `fn h`; `h()` does.
- G203. Macro: `log!()` with `macro_rules! log` gives an edge; two
  `macro_rules! log` in two files give none.
- G204. A method of a different type in another file: `AppState::a` in
  `actions.rs` calling `self.mark()` goes to `AppState::mark` in
  `state.rs`.

### Swift lookup

- G205. One namespace: `f()` in `A.swift` reaches `func f()` in `B.swift`;
  a `private func f()` or `fileprivate func f()` in `B.swift` gives no
  edge; in `A.swift` it does.
- G206. Implicit self: inside `struct Room`, `join(1)` goes to
  `Room.join(_:)` over a free `func join(_:)`; with no member of that name,
  to the free function.
- G207. Inherited and conforming: `class B: A {}` and `func f()` in
  `class A`: `f()` inside `B` goes to `A.f()`; a method in `extension P`
  reaches a type that conforms to `P`.
- G208. Same file first: free `func f()` in `A.swift` and in `B.swift`; a
  call in `A.swift` goes to `A.swift`'s, a call in `C.swift` gives no edge.
- G209. Type and initializer: `Room(id: 1)` gives edges to `Room` and to
  `Room.init(id:)`; `Room(name: "x")` with no matching `init` gives only
  the edge to `Room`.
- G210. Nested type: `Room.Kind` is reached by `Kind(...)` inside `Room`;
  outside `Room`, `Kind(...)` gives no edge.
- G211. Receiver typing: a parameter `r: Room`, `let r: Room`, `let r =
  Room(...)`, a property `var room: Room`, and `make().join(1)` with
  `func make() -> Room` each send `.join(1)` to `Room.join(_:)`.
- G212. Labels: `toggle(c)` goes to `toggle(_:)` and `toggle(id: 1, route:
  r)` to `toggle(id:route:)`; `load()` reaches `func load(force: Bool =
  false)`; `run() { }` reaches `func run(_ body: () -> Void)`;
  `toggle(x: 1)` gives none. `run { }` with no parentheses is not read as a
  call and gives none (known limit).
- G213. Unknown receiver: `x.leave()` goes to the only `leave()`; when
  some call has a receiver of a type no indexed file declares, no edge.
- G214. Several candidates: `leave()` in `Room` and in `Call`, `x.leave()`
  of unknown type: no edge.
- G215. A call of a closure parameter or local (`{ room in room() }`, `let
  f = { }; f()`) gives no edge to a function named `room` or `f`.
- G216. Protocol type: `let p: P = Room(); p.join(1)` goes to the
  requirement `P.join(_:)`, never to the witness `Room.join(_:)`, as G200
  for a trait object; `func f<T: P>(x: T) { x.join(1) }` gives no edge
  (known limit).
- G217. Extension of a type from another file: `extension Room { func
  leave() }` in `RoomLeave.swift` is reached by `r.leave()` with `r: Room`
  in a third file.

### Determinism, cache and cost

- G218. The same repo state gives the same `memod graph` bytes in two runs
  and with files listed in any order; `rustUses` and `swiftUses` return
  the same pairs for any order of the file records.
- G219. Resolution at query time: the records of `app/src/a.rs`, which
  calls `store::get()`, are the same before and after `app/src/store.rs`
  renames `get` to `fetch`; the graph has `a -> get` before and no edge from
  `a` after; the lint cache (`<git dir>/memod/index-cache.json`) keeps the
  entry of `a.rs` across that edit.
- G220. Lint is unchanged on Rust and Swift repos: `memod lint` prints the
  same findings as before members and references, also with every file
  changed (`--base` of a missing ref).
- G221. A half-edited `.rs` or `.swift` file (unclosed `impl`, a cut
  signature, an unterminated string) gives records, and `memod graph`
  still prints a graph.

## Symbol code line ranges (ADR 0003, amendment 2026-11-13)

Terms: "node `f`" is the `memod graph` symbol node `symbol:<file>#f` in
`nodes`; "range `a..b`" means that node's `line` is `a` and `endLine` is `b`,
both 1-based and inclusive, so the file's lines `a` through `b` are the
symbol's code. "Codes `f` is `N lines`" means `endLine - line + 1` is `N`.
`src/a.ts` in the first items is TypeScript; each item names its language
otherwise. The range is the span the code hash covers (ADR 0004). For Elixir
a multi-clause function's hash joins its clause slices, so the range runs
from the first clause's first token to the last clause's end.

- G222. Every symbol node, in every language, has exactly the keys `id`,
  `kind`, `name`, `line` and `endLine`, and `line` and `endLine` are whole
  numbers with `1 <= line <= endLine`. No file, topic, package, decision,
  check, memo or commit node has `line` or `endLine`. A symbol node with
  `--history` has the same `line` and `endLine` as without it.
- G223. Off by one: `src/a.ts` is
  `/** owns: [[x-f]] */\nexport function f() {\n  return 1;\n}\n`; node `f`
  is `2..4` and codes `f` is `3 lines`. Line 1 (the doc comment) is not in
  the range and line 4 (the closing `}`) is.
- G224. Doc comment: a symbol with a one-line or several-line doc comment
  above it (`/** ... */` in TypeScript and Kotlin, `///` in Rust, Swift and
  Zig, `@doc` or `#` lines in Elixir) has `line` at the declaration's first
  token, never at the comment's first line. A comment that is the *next*
  symbol's doc comment is in no range of the symbol above it.
- G225. TypeScript and JavaScript decorator: `/** d */\n@Component({ x: 1
  })\nexport class A {\n  y = 1;\n}\n` gives node `A` `3..5`: the
  decorator is on the declaration, and the statement the hash covers starts
  at `export`. A non-exported `/** d */\n@dec\nclass A {\n  y = 1;\n}\n`
  gives `2..5` (the decorator is the statement's first line), also when it
  is written over several lines. `export default @dec class A {}` gives
  `1..1`: the decorator follows `export`, so it is in the statement.
- G226. Rust, Swift and Kotlin attributes: `#[inline]`, `@discardableResult`
  and `@Deprecated(...)` on their own line directly above a declaration are
  outside its range, also when a `///` or `@doc` comment is above the
  attribute. A Swift `@discardableResult public func f() -> Int { 1 }` and a
  Kotlin `@Deprecated("x") fun f() = 1` (attribute and declaration on one
  line) give `1..1`: the attribute is on the declaration's line. A Rust
  attribute on the declaration's line is not a declaration the reader
  recognizes at all, so it gives no node.
- G227. Nested symbols: Rust `impl Store { fn get(&self) {\n    1\n  } }`
  gives node `Store::get` at the method's own line and `endLine` at the
  method's closing brace, not the `impl`'s; a Rust inline
  `mod tests { fn helper() {} }` gives `tests::helper` at the function's own
  lines (a module has no symbol node, so it has no range); Swift `struct Room { var x = 1 }` gives `Room.x` inside `Room`'s
  range. A top-level symbol's range never holds another top-level symbol's
  declaration.
- G228. Methods (ADR 0005): every Rust member (`Store::get`,
  `<Config as Default>::default`, `tests::helper`) and Swift member
  (`Room.join(_:)`, `Room.init(id:)`, `Room.x`) has a range, and it is the
  member's own declaration; a member with a body ends at the body's closing
  brace, and two Swift overloads (`Room.join(_:)`, `Room.join(id:)`) are two
  nodes with their own ranges.
- G229. End of file: `export function f() {\n  return 1;\n}` with no final
  newline and no code after it gives `1..3`; the same file with a final
  newline also gives `1..3`, never `1..4`. A one-line `export const x = 1`
  at the end of a file with no newline gives `1..1`.
- G230. CRLF: a TypeScript or Rust file whose lines end `\r\n` gives the
  same `line` and `endLine` for every symbol as the same file with `\n`, and
  no line count includes a `\r`. A CRLF file whose last line has no `\r\n`
  behaves as G229.
- G231. One-line symbol: `export const x = 1;` gives `1..1`; Rust
  `pub struct S;` `1..1`; Swift `let x = 1` `1..1`; Kotlin `val x = 1`
  `1..1`; Zig `pub const n = 1;` `1..1`; Elixir `def f, do: :ok` inside a
  module `1..1` at its line.
- G232. Multi-line declaration: a Rust `fn` whose signature spans several
  lines has `line` at the `fn` and `endLine` at its closing brace; a
  TypeScript class with a multi-line body ends at its last `}`; a Zig
  `pub const S = struct {\n    x: u8,\n};` gives `1..3` (its `;` is the
  end).
- G233. Overloaded or duplicate names: `function h() {}\nfunction h() {}\n`
  gives one node `h` whose range is the *last* declaration's, the record the
  node map keeps; `var x; var x;` likewise. Kotlin overloads of one name
  give one node at the first declaration, as the reader keeps it.
- G234. Cache made before the change: `index-cache.json` written by a reader
  whose records have no `endLine` is not read as the new shape; the first
  `memod lint` after the upgrade (the command that reads and writes the
  cache) rebuilds every entry, and a following `memod graph` then gives
  every symbol node `line` and `endLine`, never a missing or `null`
  `endLine`. A cache the new reader writes is reused and gives the same
  ranges on the next run.
- G235. Elixir multi-clause: `def f(0), do: 0` and `def f(n) do\n    n + 1\n  end`
  in one module give one node `f` whose `line` is the first clause's line
  and whose `endLine` is the last clause's last line (its `end`); adding a
  clause later extends `endLine`, and a comment or blank line between the
  clauses is inside the range.
- G236. `endLine` never exceeds the file's line count and never reaches into
  the declaration after the symbol; `memod topics`, `memod history`,
  `memod view` and lint findings print the same bytes as before the fields
  were added (their lines come from the record's `line`, which is
  unchanged).

## Open

- Rust crate root (G19): `rustImportTargets` lists the crate root
  (`lib.rs`, `main.rs`) as a candidate of every `crate::` path, so every
  file with a `crate::` use imports `lib.rs` in the graph, and `memod uses`
  on any module that `lib.rs` declares lists nearly every file of the crate.
  The view draws the same link (it picks the first candidate). Changing it
  changes `importLinked`, lint findings and the view output, so it is not
  part of this step.
- Re-exports are not imports: `FileRecord.imports` holds import statements
  only, so a barrel file with `export * from "./b.ts"` has no `imports` edge
  to `src/b.ts`, though symbol edges pass through it (G72, G73). Adding
  re-exports to `imports` changes `importLinked`, `duplicate-owner` and
  `boundary-violation`, so it waits for a step that may change lint findings
  (ADR 0002).
- Uses by code outside a symbol (G97 to G99) are lost. Attributing them to
  the file, or making those declarations symbols, is open; the second
  changes `untagged-export` findings.
- A TypeScript overload signature is not part of any symbol record, so a
  change to it alone is no code change of the function (G159). Hashing it
  with the implementation changes the hash of a `verified` overloaded
  function, so it waits for a step that may change `memod.checks.json`.
- A Zig `fn` whose return type is a braced type (`fn f() struct { x: u8 } {`)
  ends at that type's closing brace, so a change to its body is not a code
  change.
