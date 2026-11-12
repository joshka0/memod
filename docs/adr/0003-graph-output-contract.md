# ADR 0003: What `memod graph` promises a consumer

Date: 2026-11-12. Topic: [[memod-graph]].

## Context

A second tool loads `memod graph` into a graph database, next to commit and
decision records, so an agent can ask "why is this symbol the way it is" and
"this decision changed: which code rests on it". Its prototype read git
itself and could link a commit only to a file. memod already holds the two
missing facts: the intent tags of each symbol, and which commit changed which
symbol (`memod history`). If the consumer derives them again, the two tools
disagree on the first edge case.

`memod graph` builds from the index, which is cached per file and costs about
0.5 s on this repo. `memod history` reads every version of a file and runs
`git log -L` per symbol. For the whole repo that is one `git log` per file and
one `git log -L` per symbol: about 8 s here, and it grows with commits and
symbols.

## Options

- A. Print intent and history in every `memod graph` run. One output, but
  every run, also `memod uses` and `memod path`, which build the same graph,
  pays the history cost.
- B. Print intent always, and history behind `--history`. Intent comes from
  the index at no git cost. History costs only the runs that ask for it.
- C. A separate command for history (`memod commits`). The consumer joins two
  outputs, and node ids must agree across them anyway.
- D. Leave history to the consumer. It keeps a second rule for "a commit
  changed a symbol", which drifts from `memod history`.

## Choice

B.

- Node ids are `<kind>:<name>`: `file`, `topic`, `package`, `symbol`,
  `memo`, `check`, `commit`. A decision's id is `decision:` and the first 16
  hex digits of the SHA-256 of `<what> because <because>`: equal text on two
  symbols is one decision, and the id is short and fixed. A consumer joins on
  ids and never parses one field to find another node.
- Every edge is `{ kind, from, to, ... }`, and both ends are nodes in the same
  output.
- `decided`, `verified` and `premise` edges go from the tag's carrier: the
  symbol, or the file for a header tag. `pre:` and `post:` stay out: they are
  contracts, not intent another tool joins on.
- The graph never reads `memod.checks.json`: a `check` node exists for every
  check a tag names. Lint owns whether the manifest agrees.
- `--history` adds a `commit` node per commit reachable from `HEAD`, with its
  full id, author date and subject, and `changes` edges to the indexed files
  it touched and the indexed symbols it changed. Both come from
  `commitChanges` in `src/history-command.ts`, which uses the reader and the
  rule (`shapingVersions` in `src/history.pure.ts`) that `memod history`
  uses. One owner: a commit the graph links to a symbol is one that
  `memod history <file>:<symbol>` shows.
- The same repo state gives the same bytes: nodes sort by id, edges by kind,
  from and to.
- The README holds one table of every node and edge kind. A new kind is added
  to it in the same change.

## Consequences

- A consumer may rely on: the id scheme, the edge shape, that both ends exist,
  the sort order, and the fields the README table lists. New kinds may be
  added; a consumer ignores kinds it does not know.
- A decision whose text changes is a new node. The old text is not in the
  graph; `--history` shows the commit that changed the symbol's tags.
- `changes` edges reach only nodes of the current graph: a deleted symbol or
  file, and a file memod does not index, get none.
- The `--history` code rule is `git log -L:<symbol>:<file>`, as in
  `memod history`. It takes the first function line that matches the name as
  a regex, and its range ends at the next function line, so it can miss a
  change (a name that another line also holds), give a change of the next
  symbol's doc comment to the symbol above it, and find no Elixir function
  (indented `def`). Fixing it means one rule for both commands, such as a
  hash of each symbol's code in every parsed version; that changes the record
  shape and the cache, so it is a separate decision. ADR 0004 (2026-11-12)
  replaces the rule with that hash.
- `memod uses` and `memod path` build the plain graph, so they never pay for
  history; the intent nodes add no edge they walk.
