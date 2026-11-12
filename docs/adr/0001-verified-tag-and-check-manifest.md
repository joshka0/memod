# ADR 0001: `verified` tag and check manifest

Date: 2026-11-10. Topic: [[memod-lint]].

## Context

A formal check (a Quint model, a Bend proof) covers named code. The record of
that code was a table and a sync commit in the verify skill. No tool read it.
On 2026-11-10 `src/stats.pure.ts` changed three times, and only the skill's
table said that `quint/event-log/check.sh` had to run again. Each change also
needed a second commit to move the sync commit, because a commit cannot hold
its own id.

## Options

- A. Keep a sync commit in the verify skill, and compare `git diff <sync>` in
  lint. It works by file, needs the second commit, and fails in a shallow CI
  clone that lacks the sync commit.
- B. Tag the covered symbols, and store a hash of their code in a manifest
  when the check passes. Lint compares hashes.
- C. Change nothing.

## Choice

B, with a hash for each symbol, and with `memod verify` as the only writer of
the hashes (operator choice, 2026-11-10).

- `verified: <check>` in a symbol's doc comment names the check that covers it.
- `memod.checks.json` holds, for each check, its `run` command and a `covered`
  map from `<file>#<symbol>` to the hash of the symbol's code. The hash leaves
  out the doc comment.
- `memod verify <check>` runs the command. It writes the hashes only when the
  command exits 0 and the tagged code did not change during the run.
- Lint reports `stale-verification` when a tagged symbol's code differs from
  its hash or has none, and when a recorded symbol is gone or lost its tag.

## Consequences

- The code change and the new hashes go into one commit.
- A hash proves that the check ran on this code. It does not prove that the
  model still describes the code: the verify skill keeps that judgment.
- New code that writes the guarded state but carries no tag is not seen.
- A format-only change of a covered symbol asks for a new run.
- Zig symbols cannot carry the tag: the Zig reader does not know where a
  declaration ends. (Withdrawn 2026-11-12, see the amendment.)
- `run` is a shell command from a repository file, with the same trust as a
  `package.json` script.

## Amendment, 2026-11-12: Zig symbols carry `verified:`

Operator decision, 2026-11-12. A Zig symbol tagged `verified: <check>`
behaves as in every other language: lint reports `stale-verification` until
`memod verify <check>` records its hash, and the tag itself is no
`malformed-tag`. The Zig reader no longer reports one, so the comment's other
tags count as they did before.

The reason for the exception no longer holds. Since ADR 0004 the Zig reader
blanks strings and comments, tracks brace depth, and ends a declaration at
its first brace pair outside parentheses and brackets or at its `;`; every
Zig symbol carries a code hash. The exception had also become inconsistent:
the reader reported the `malformed-tag` but kept the tag, so the graph showed
the `verified` edge, and a tag naming a listed check got a
`stale-verification` as well.

The ADR 0004 limit applies to the hash: a Zig `fn` whose return type is a
braced type ends at that type's closing brace, so a change to its body does
not ask for a new run.
