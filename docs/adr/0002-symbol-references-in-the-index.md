# ADR 0002: Symbol references in the index

Date: 2026-11-12. Topic: [[memod-graph]].

## Context

`memod graph` linked files only. The question "what uses this symbol"
(`memod uses <file>:<symbol>`) needs edges from symbol to symbol. memod
already parses TypeScript and JavaScript with `oxc-parser`, but read only the
top-level statements. oxc-parser's JavaScript API returns the syntax tree and
the import and export tables, not scopes or bindings.

The index is built per file and cached per file, keyed by the git blob id of
that file (`buildIndex`, `src/index-build.ts`). A cached record must stay
right when another file changes.

## Options

- A. Store resolved edges in the index: each symbol lists the SymbolIds it
  uses. Resolving an import needs the other file's exports, so one file's
  records would depend on other files, and the per-file cache would serve
  stale edges after an edit elsewhere.
- B. Store what the file itself shows, and resolve in the graph. Each symbol
  lists the names it uses and the import each came through. Each file lists
  its exports. The graph unit resolves a name to its declaring symbol with
  `resolvedImports` and the export tables of the other files.
- C. Resolve by name only, as a tags query or a word scan does: a name links
  to every symbol of that name. No scope work, but a local that shadows an
  import gives a false edge, and two symbols of one name are confused.

## Choice

B.

- `SymbolRecord.refs`: the names the symbol's code uses. Each is a top-level
  name of its file, or an import binding: the specifier and the name the
  other file exports (`default`; the member for `ns.member`). `typeOnly` is
  true when every use is erased at run time.
- `FileRecord.exports`: each export of the file. A local name, or a
  re-export: the specifier and the imported name (`*` for a namespace or an
  `export *`). An exported import binding is stored as a re-export.
- `src/symbol-refs.pure.ts` walks the syntax tree with a scope stack. Values
  and types are separate spaces. A local binding hides a top-level name or an
  import; a top-level declaration hides an import of the same name.
- `symbolResolver` in `src/graph.pure.ts` is the one owner of resolution. It
  follows `export { x } from` and `export *` chains, as ES modules read them,
  and stops on a cycle.
- `refs` and `exports` are present on TypeScript and JavaScript records only.
  Their absence tells `memod uses` that a symbol's language has no symbol
  edges.
- `parserId` hashes `src/symbol-refs.pure.ts` with the other extractor
  modules, so cache entries made before this change are dropped and rebuilt.
  No migration.

## Consequences

- An edit to one file never makes another file's cached records wrong.
- The graph resolves every reference on each `memod graph` or `memod uses`.
  Lint does not resolve references, so lint pays only the deeper extraction.
- A call on a value (`client.send()`) gives no edge: that needs types.
- Code outside a symbol gives no edge: top-level statements (`main();`),
  `export default` of an expression, and destructured top-level declarations,
  which are not symbols today. Making them symbols changes lint findings.
- Dynamic `import()` and `require()` give no edge.
- `FileRecord.imports` still holds import statements only. A re-export
  specifier is resolved with `resolveImport`, the function `resolvedImports`
  uses for TypeScript paths. Adding re-exports to `imports` would give barrel
  files their file edges, but it changes `importLinked`, `duplicate-owner` and
  `boundary-violation` findings, so it waits for a step that may change lint.
- Rust, Swift, Kotlin, Elixir and Zig records carry no `refs` yet. A later
  reader adds them in the same shape.
- The cache file grows by the size of the references.

## Amendment, 2026-11-12: Rust and Swift

ADR 0005 adds references for Rust and Swift under this ADR's split: each file
stores what it shows, and the graph resolves. They do not use the shape of
`SymbolRecord.refs`: a Rust or Swift reference needs its form, its path, its
labels and what the text says about its receiver, and the item whose scope it
is read in. They live in `FileRecord.names`, and `rustUses` and `swiftUses`
resolve them beside `symbolResolver`. The consequence "a later reader adds
them in the same shape" no longer holds for these two languages.
