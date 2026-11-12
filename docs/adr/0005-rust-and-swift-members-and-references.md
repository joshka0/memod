# ADR 0005: Rust and Swift members and references by a name scan

Date: 2026-11-12. Topic: [[memod-graph]].

## Context

`memod uses <file>:<symbol>` had symbol edges for TypeScript and JavaScript
only (ADR 0002). The Rust and Swift line readers read top-level items, so
they knew no method of an `impl`, a type or an `extension`, and no reference.
The plan put each way of adding them through a five-part gate, run by a
frozen harness (`spike/harness/`, commit `eeead66`):

1. Install: no added dependency version and no added install regression.
2. Hook cost: at most 150 ms added CPU in the edit hook, against an A/A
   noise floor under 15 ms.
3. Parity: today's top-level records unchanged on every corpus file.
4. Gain: reference recall at least 90% and precision at least 80% against a
   rust-analyzer oracle on 50 sampled Rust symbols.
5. Broken input: no throw on truncated or damaged files.

The corpora were herdr and turbovec (Rust, 126 files) and yada (Swift, 170
files).

## Options

- A. A tree-sitter reader (`web-tree-sitter` and the Rust and Swift
  grammars) that collects declarations and uses from the syntax tree, with
  the TypeScript resolution rule.
- B. A name scan: the line readers also find the declarations inside
  containers, and a scan of the blanked code lists each name the code uses,
  with how it was qualified and what the text says about the receiver. Names
  resolve by each language's scoping as far as the text shows it.
- C. Methods only: member records with no references. `memod uses` still has
  nothing to walk.
- D. Nothing.

## Measurements

Spike A is commit `e225c2b`, spike B commit `75a18d3`; the holdout report is
`holdout-report.md` in the plan's scratch folder.

| | A | B |
| --- | --- | --- |
| Install | adds 10 dependency versions; a lifecycle-script check could not see them | adds none |
| Rust, first sample (50 targets, 56 edges): recall / precision | 66.07% / 90.24% | 98.21% / 93.22% |
| Rust, holdout (100 new targets, 298 edges): recall / precision | 40.27% / 93.02% | 78.19% / 97.49% |
| Holdout recall by stratum: free / method / trait member | 97.6% / 35.9% / 0.9% | 98.8% / 94.2% / 47.8% |
| Swift audit of 40 sampled edges: confirmed | 25 (62.5%) | 38 (95%) |
| Added CPU of one warm read of a median file, built JavaScript | Rust +266 ms, Swift +431 ms | Rust +2.8 ms, Swift +1.5 ms |
| Parity, Broken input | pass | pass |

Limits of these numbers:

- B was written while its author scored it against the first sample, so the
  first sample is in-sample. The holdout drew 100 new symbols from the same
  two repositories after both spikes were frozen. It tests new symbols, not
  new repositories.
- The oracle is incomplete. rust-analyzer omitted four real calls to
  `validate_name` in the first sample, which a fresh session then found; B's
  four "false positives" there are those calls. Both oracles ran without
  build scripts and procedural macros, on Linux `cfg` only. Precision is
  precision against the oracle, not proven semantic precision.
- Two related targets (`GhosttyResultExt::into_result` and its one
  implementation) hold 107 of the 298 holdout edges. B finds 52 of them,
  A none; they move the aggregate a lot.
- Swift has no oracle: no SourceKit-LSP truth exists on this box. Swift
  recall is unmeasured, and the audit checks only edges a candidate emitted.
- B's spike computed every edge inside the hook, which cost about 800 ms. The
  +2.8 ms above is the read alone; this ADR moves resolution to query time,
  which is what makes B's hook cost small.

Production differs from the frozen spike B on the two pinned samples by one
oracle edge each, both intended:

- First sample: `adaptive_simpson_rec` calling itself
  (`turbovec/src/codebook.rs`). The graph never gives a symbol an edge to
  itself (G89), in any language; a recursive call says nothing `memod uses`
  can show.
- Holdout: `Config::validated_keybinds` calling
  `BindingRegistry::reserve_if_unbound` (`herdr/src/config/keybinds.rs`),
  a method of an `impl` declared inside `validated_keybinds`'s own body. An
  item in a function body is part of that function's code and no member
  (R50, R59): it counts for the function, so the call is a use of the
  function by itself and falls under the same rule. The spike made such
  methods members; production does not, because nothing outside the body
  can name them.

## Choice

B (operator decision, 2026-11-12), built as measured.

The name scan reached **78% recall on unseen Rust symbols against a 90%
rule**. It was still chosen because:

- It fails the rule on trait members (48%), where the scan does not follow
  dispatch through a trait. Free functions (99%) and inherent methods (94%)
  pass. Calls to trait members are a stated limit, not a hidden one.
- Its precision held on the holdout (97.5%), so the edges it gives can be
  trusted; a missing edge misleads less than a wrong one.
- A, the parser, scored lower on every stratum (40% recall), added ten
  dependencies with an install-script blind spot, and cost about 100 times
  more per read.
- C and D leave `memod uses` with nothing to say for Rust and Swift.

How it is built:

- A member record is a SymbolRecord with `member: true`, named with its
  containers. Rust: `Type::method`, `<Type as Trait>::method`,
  `Trait::method`, `module::item` for an inline `mod`; an `extern` block adds
  nothing. Swift: `Type.method(label:)`, `Outer.Inner.init(id:)`, an
  extension by the type it extends.
- The Index keeps members in `members`, apart from `symbols`. Lint, `memod
  topics`, `report`, `view`, `stats` and the event log read `symbols` only,
  so no finding appears or disappears. `memod graph`, `memod uses` and
  `memod history` read both.
- `FileRecord.names` holds what the file shows: every item at any depth,
  Rust `use` entries, and each reference with its form, path, labels and
  receiver. A receiver is stored as what the text says about its type
  (`self`, an annotated local, `x.field`, `f(...)?`), resolved to a type
  only at query time.
- `rustUses` and `swiftUses` (`src/rust-uses.pure.ts`,
  `src/swift-uses.pure.ts`) resolve the references of every file when the
  graph is built. TypeScript keeps `symbolResolver`. The rules are the
  candidate's; their doc comments own them.

## Consequences

- An edit to one file never makes another file's cached records wrong, as
  in ADR 0002. The edit hook pays the deeper read of the edited file and a
  larger index cache.
- Measured on this build (built JavaScript, one CPU, paired runs with an
  A/A arm, 2026-11-12): the edit hook on one edited file costs +76 ms CPU
  for Rust (herdr, A/A 12 ms) and +60 ms for Swift (yada, A/A 5 ms), mostly
  parsing and writing the larger cache (herdr 2.7 to 6.1 MB). A cold read
  of the Rust corpus (126 files) costs +264 ms (A/A 9 ms), over the plan's
  150 ms limit; Swift (170 files) +133 ms. Most of it is the reference scan
  in a process that has not warmed up; a warm read costs about +70 ms.
- The cold limit is a measured miss, accepted (operator decision,
  2026-11-12): a cold read of the Rust corpus costs +264 ms CPU against the
  plan's 150 ms (36 paired runs, A/A 9 ms). The cause is the scan of every
  name the code uses (about 91,000 candidate names, 37,500 stored
  references): the scan, its path reading, receiver typing and binding
  checks, run in a process that has not warmed up. It is accepted because a
  cold index happens once per worktree or after a memod upgrade, and the
  later step that makes lint read members needs the references in the
  index; computing them only for graph runs would give two kinds of record.
- `memod graph` and `memod uses` resolve every Rust and Swift reference on
  each run; nothing is cached between queries. The resolution takes about
  0.2 s for the Rust corpus and 0.12 s for yada in a fresh process; `memod
  graph` on herdr costs +0.7 s CPU, on yada +0.15 s.
- The names in the lint cache are read by no command yet: `memod graph`,
  `memod uses` and `memod path` build their index without the cache, so
  they read every file again.
- A call on a value whose text states a trait type (`&dyn Store`,
  `Box<dyn Store>`, `impl Store`) or a Swift protocol type (`let p: P`) gets
  an edge to the trait's or protocol's declaration (`Store::get`,
  `P.join(_:)`), because the text names it. It gets no edge to an
  implementation or a witness: which one runs is chosen at run time. A call
  on a generic parameter (`T: Store`, `<T: P>`) gives no edge, since the
  scan reads no bounds. Inferred types (closure parameters, `for`
  bindings, most chained calls), overloads chosen by argument types, macro
  and procedural-macro expansions, and `#[path]` give no edge either.
  `#[cfg]` variants are all read. A name with several candidates gives no
  edge.
- A Rust crate is named by the folder that holds its `src/lib.rs`, as the
  spike did; a crate at the repository root has no such folder, so a
  `<crate>::` path into it, as in an integration test, gives no edge.
- A member's tags are read: they give graph edges, `memod history` follows
  them. Lint reads no member, so a member's `owns` tag is no duplicate owner,
  its `verified` tag is not checked, and a malformed tag on a member gives no
  finding until the step that makes lint read members, which needs its own
  ADR.
- `memod uses` and `memod history` split `<file>:<symbol>` at the first colon
  after a source file extension, not at the last colon, because member names
  hold colons.
- The cache grows by each file's `names`, and the readers' modules join the
  cache key, so old entries are rebuilt.
- Kotlin, Elixir and Zig still have no symbol edges.
