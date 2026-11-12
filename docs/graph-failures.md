# Code graph: failure list

`memod graph`, `memod uses` and `memod path` answer questions from the
index: which file imports which, and which file owns which topic. Each item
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
  `package:<specifier>` and `"kind": "package"`.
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

## Open

- Rust crate root (G19): `rustImportTargets` lists the crate root
  (`lib.rs`, `main.rs`) as a candidate of every `crate::` path, so every
  file with a `crate::` use imports `lib.rs` in the graph, and `memod uses`
  on any module that `lib.rs` declares lists nearly every file of the crate.
  The view draws the same link (it picks the first candidate). Changing it
  changes `importLinked`, lint findings and the view output, so it is not
  part of this step.
