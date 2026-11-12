# ADR 0004: A commit changes a symbol's code when the symbol's code hash changes

Date: 2026-11-12. Topic: [[memod-graph]].

## Context

`memod history <file>:<symbol>` and `memod graph --history` share one rule
for "this commit changed this symbol's code" (ADR 0003). The rule was
`git log -L:<symbol>:<file>`. git takes the first line that its diff driver
counts as a function line and that matches `<symbol>` as a regex, and the
range ends before the next function line. That fails in four ways:

- A name that another function line holds first is missed or misplaced:
  `main` in `bench/recall.ts` matches `const MEMOD_MAIN = ...`, so commit
  `b28dec9`, which changed `main`, had no edge to it.
- The doc comment of the next symbol lies in the range: an edit of `g`'s doc
  comment counts as a code change of the symbol above it (G133, G134).
- An indented definition is never a function line, so no Elixir `def` is
  found; Elixir symbols got only tag changes.
- A regex character in a name changes what it matches: `y$` matches only a
  line that ends in `y`, so a change to `function y$()` is missed.

The rule also cost one `git log -L` per symbol: about 7 s of the 7.3 s that
`--history` took on this repo.

A code hash already existed for symbols tagged `verified` (ADR 0001): each
reader hashes the symbol's code without its doc comment. `memod history`
already parses every version of the file to read the tags.

## Options

- A. Keep `git log -L` and patch it: escape the name, anchor it to a
  declaration form, set an `xfuncname` per language for indented
  definitions. Each patch is per language and per diff driver, the doc
  comment of the next symbol still lies in the range, and the cost stays.
- B. Compare code text: give every symbol record a code hash, and call a
  commit a code change of a symbol when the symbol's hash in that commit
  differs from its hash in the commit's parents.

## Choice

B (operator decision, 2026-11-12).

- Every `SymbolRecord` carries `codeHash`, by the rule its reader used for
  `verified` symbols: TypeScript hashes the statement from the first token
  after the doc comment; Rust, Swift and Kotlin hash from the declaration's
  first token to its closing brace or `;`; Elixir hashes every clause of the
  function. The hashes of `verified` symbols keep their values, so
  `memod.checks.json` stays valid.
- Zig, which had no hash, now gets one: its scanner blanks strings and
  comments and tracks brace depth, which is what the Rust and Swift reader's
  `declarationEnd` needs. A Zig declaration ends at its first brace pair
  outside parentheses and brackets, or at its `;`.
- `shapingVersions` compares the hash of the symbol in a version with its
  hash in each parent of that commit. A version changed the code when it
  differs from every parent. No parent, or a parent without the symbol or
  the file, counts as no code. A merge that takes one side unchanged does not
  change the code. The `git log -L` call is gone; there is no fallback.
- Parents, not the version listed before, because on a branch the version
  listed before can be another branch's commit, which lacks this branch's
  code.
- First appearance and deletion change the code. A doc-comment edit does not.
  Whitespace inside the code does. A file rename follows the symbol by name:
  the parent's copy is read at the old path. A symbol rename that the tag
  timeline follows (same `owns` topic) is a tag change. A rename it does not
  follow deletes one symbol and adds another.
- `memod history` lists versions with `git log --follow --date-order`, so a
  parent comes before its children even when both were made in one second
  (G140).

## Consequences

- The index schema changes: `codeHash` is required on every record. The
  index cache key hashes the reader modules, so old cache entries are not
  reused.
- `--history` takes about 3.1 s on this repo instead of about 7.3 s. Each
  version's parent copy is read by blob, and a text is parsed once.
  `memod graph` without `--history` takes the same time as before.
- A whitespace-only change inside a symbol is a code change, as it is for
  `stale-verification` (ADR 0001).
- TypeScript names that one statement declares (`const a = 1, b = 2`) share
  the statement's hash, so a change to one is a change to both. A TypeScript
  overload signature is in no record, so a change to it alone is not seen.
- A Zig `fn` whose return type is a braced type (`fn f() struct { ... } {`)
  ends at that type's closing brace, so a change to its body is not seen.
- The tag timeline still compares each version with the version listed
  before it, not with its parents. On concurrent branches a commit can show
  a tag change that another branch made. Making the tag timeline read
  parents is a separate step (failure list, Open).
- Zig `verified:` stays a `malformed-tag`. With a hash, the reason ADR 0001
  gives (the reader does not know where a declaration ends) no longer holds.
  Allowing the tag changes lint findings, so it is a separate decision.
  Until then, a Zig `verified:` that names a listed check also gets a
  `stale-verification` until `memod verify` records its hash; before, the
  missing hash matched the missing record.

## Amendment, 2026-11-12

Operator decisions, 2026-11-12. The tag timeline compares each version with
its parents, by the rule above: a commit changed a symbol's tags when they
differ from its tags in every parent, and renames are followed per parent.
The consequence "the tag timeline still compares each version with the
version listed before it" no longer holds. Zig symbols carry `verified:` (ADR
0001, amendment), so the consequence "Zig `verified:` stays a
`malformed-tag`" no longer holds either.

## Amendment 2, 2026-11-12: merges are versions

Operator decision, 2026-11-12 (option A of the G170 report).

What changed:

- `memod history` and `memod graph --history` no longer read `git log
  --follow -- <file>`. They read the history of `HEAD` once per run, with
  three `git log` calls: the commits in `--date-order`; each commit's diff
  against each parent, renames detected (`-M --diff-merges=separate
  --raw`); and each merge's dense combined diff (`--merges --cc`).
- A file is followed back from `HEAD` through every commit's parents. Its
  path in a parent is the path that commit's diff against that parent gives,
  so a file renamed on one side of a merge is read at its old path on that
  side only. A commit that takes the file unchanged from a parent is not a
  version, and only that parent is followed, as `git log -- <path>` does.
- A commit whose file differs from every parent is a version, merges
  included. The parent rule above then decides which symbols it changed:
  a merge that resolves a conflict with a third body changes that symbol,
  and a merge that takes each symbol from one side changes none.
- A commit changed the file (the `changes` edge to the file) when it is a
  version and git shows a patch for it: always for a commit with one parent
  or none, and for a merge only when its dense combined diff has a hunk for
  the file. A merge that only joins both sides' changes has no file edge.
- The rename rule of the tag timeline (owned by `tagTimeline`'s doc
  comment) holds per parent on a branch as on linear history, and is
  followed only when the pairing is unique: with two candidates that share
  a topic, no rename is followed, and the symbols are deleted and added.
  Before, the first candidate in file order was taken.

Why: `git log --follow` lists no merge and follows one name through the
whole walk. A merge's text was therefore never a version, so a symbol
renamed on a branch lost its identity at the merge (G170): the last listed
version was the other side's commit, which still had the old name, and
every later version's parent was a text no version held. A commit on the
side that kept the old file name was not listed at all. The same omission
was the known limit G161. Reading each merge against each parent is the
rule this ADR already states for code and tags; only the listing missed it.

Consequences:

- G161 is no longer a limit: a conflict resolved with a third body has
  changes edges to the file and the symbol. G170 holds.
- The consequence "`memod history` lists versions with `git log --follow
  --date-order`" no longer holds; the order is the walk's `--date-order`,
  so G140 still holds.
- `--history` takes about 3.2 s on this repo instead of about 6.2 s (one
  walk instead of one `git log --follow` per file). `memod history` on one
  file reads the whole history too, so on a large repo it costs more than a
  per-file `git log` did.
- On this repo, the merge `1ace1a4` (a conflict in `src/cli.ts` resolved by
  hand) gains a changes edge to `src/cli.ts`; no other edge changes.

