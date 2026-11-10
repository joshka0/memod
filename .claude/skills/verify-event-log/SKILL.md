---
name: verify-event-log
description: Check memod's event-log counting promise (`memod stats` counts a resolved finding at most once per fix) with the Quint model in quint/event-log. Use when you change runLint in src/cli.ts, withLintLock, worktreeId, eventLog/readEvents/record in src/event-log.ts, src/stats.pure.ts, or the duplicate-owner rule or finding dedupe in src/lint.pure.ts.
---

# Verify the event-log counting promise

**Promise:** `memod stats` counts a resolved finding at most once per fix that really removed it.
**Harm if broken:** the resolution counts and the reused share overstate how many duplicates memod prevented, so the usage stats look better than memod is.

## When a change touches the verified code

The covered symbols carry `verified: verify-event-log` in their doc comments. List them:

```sh
grep -rn "verified: verify-event-log" src
```

`memod lint`, the edit hook and the pre-commit hook report `stale-verification` when the code of a covered symbol changed since the check last passed. `memod.checks.json` holds the hash of each symbol at that run. To see the changes since then:

```sh
git log -1 --format=%h -- memod.checks.json   # the commit of the last recorded run
git diff <that commit> -- src
```

What the check covers in each symbol:

| Symbol | What the check covers |
| --- | --- |
| `runLint` in `src/cli.ts` | the order: `withLintLock`, `buildIndex`, `lint`, `worktreeId`, `readEvents`, `previousFindings`, `carriedFindings`, `resolveFindings`, `record`, unlock |
| `withLintLock`, `worktreeId`, `eventLog`, `readEvents`, `record` in `src/event-log.ts` | the lock, the worktree id and the log |
| `buildIndex` in `src/index-build.ts` | the index and its cache (outside the model, see below) |
| `previousFindings`, `carriedFindings`, `resolveFindings`, `summarize` in `src/stats.pure.ts` | what counts as a resolution |
| `lint` in `src/lint.pure.ts` | the duplicate-owner rule and the dedupe of equal findings |
| `importLinked` in `src/imports.pure.ts` | decides `reused` and clears duplicate-owner; links by relative import, Rust `use` path (`rustImportTargets`) Elixir module name (`elixirImportTargets`), Kotlin import (`kotlinImportTargets`) and Kotlin same-package use (`uses`) |

When you add code that writes the event log or decides a resolution, tag it too. memod cannot see untagged code.

## Run the check

```sh
(cd quint/event-log && pnpm install --frozen-lockfile) && memod verify verify-event-log
```

In this repo `memod` is `node src/main.ts`. `memod verify` runs `quint/event-log/check.sh` and, when it passes, records the covered code in `memod.checks.json`. Run it only after you have confirmed that the model describes the changed code (see the last two sections). Commit `memod.checks.json` with your change.

It needs Java 21 through `mise` (`mise exec java@temurin-21`). It runs in about 2.5 minutes, mostly the plants. Logs go to `quint/event-log/results/`.

| Exit | Meaning |
| --- | --- |
| 0 | Every check passes. This is the expected result when `memod lint` reports no `stale-verification`. |
| 1 | A check failed. The line that starts with `FAIL` names the step and the log. |

What it runs:

1. `quint typecheck` on `event_log.qnt`.
2. TLC (`quint verify --backend tlc`, 2 workers, 2 GB) on three instances, up to 14 steps:
   - `single`: one worktree, one runner. It must pass.
   - `shared`: two runners in worktree A and one in worktree B, with the per-worktree lock. It must pass.
   - `unlocked`: two runners in worktree A without the lock. It must fail; if it passes, the invariant cannot see overlapping runs.
3. `replay.mjs`: 2000 random traces of `shared` (seed 42) driven through the real `extractRecords`, `lint`, `previousFindings`, `resolveFindings` and `summarize`, with the log kept as JSON lines. The counts must agree at every step. It then drives the fixed cases F2, F3 and F6 through the real code and fails if one comes back.
4. `plants.sh`: 8 planted bugs in a scratch copy of `src/`. The replay must catch each one.

## Fixed findings

These were real bugs at `0f67695` (F4 until `84b7b00`). The checks keep them fixed.

- **F1, overlapping lints.** Two lint runs in one worktree (for example the edit hook and pre-commit) counted one fix twice: each run read the log, then appended, and the other run did the same in between. Fix: `withLintLock` holds one lock per worktree from before `buildIndex` until after `record`: an SQLite exclusive transaction on `<git dir>/memod/lint-lock.db`, which the OS releases when the process dies. A run that cannot take the lock in 60 s, or cannot write `<git dir>/memod`, lints but does not log. Guard: the model's `LOCKED` instances. The lock is I/O, so the replay does not bind it; `test/worktree-log.test.ts` tests it.
- **F2, repeated `owns` tag.** A comment that repeated a tag gave two equal findings, and one fix gave two resolutions. Fix: `lint` drops equal findings. Guard: the F2 case in `replay.mjs` and the `repeated-tag-twice` plant.
- **F3, two worktrees, no overlap.** All worktrees of a clone share one log, and `previousFindings` took the latest event from any worktree, so an unfixed worktree put the finding back. Fix: each event carries the worktree's random id (`<git dir>/memod/worktree-id`), and `previousFindings` reads only events from the same worktree. Events written before this field have no id, so they are never previous findings, and `summarize` does not count their resolutions, which can be double counts. `worktreeId` writes the id file atomically and replaces an id that is not 16 hex characters. Guard: `worktreesTest`, the F3 case in `replay.mjs`, and the `other-worktree-counts` plant.

- **F5, deleted file.** A whole-repo run dropped a deleted file from its scope, so deleting a duplicate logged no resolution (kemdash `actor.ts`, 2026-11-09). Fix: on a whole-repo run, `previousFindings` also reads files that hold a finding in an earlier event of the worktree, and a whole-repo event counts as a check of every file, so the finding resolves once. Guard: the replay deletes `b.ts` on every odd `Fix`, and the `deleted-file-counts-again` plant.

- **F6, rule that did not run.** Lint applies untagged-export and filler-topic only to changed files and to `--only` files. A whole-repo run after an `--only` run skipped the rule on a file equal to the base, and the missing finding counted as `fixed` with no edit (model review, 2026-11-10). Fix: `resolveFindings` does not resolve an untagged-export finding while the symbol is still an untagged exported value, or a filler-topic finding while the symbol still owns the topic. The run stores such a finding as `carried`, so the later real fix counts once. Guard: the F6 case in `replay.mjs`, the `unrun-rule-counts-as-fix` plant, and `test/code-state-resolution.test.ts`. No concurrency is involved, so the model does not hold it.

- **F4, edit during `buildIndex`.** `buildIndex` reads files one at a time, so an edit during a run could give an index that never existed, and a run could count a resolution with no fix. Fix: `buildIndex` in `src/index-build.ts` compares each file's size, change times and inode before and after it reads, and returns `stable: false` when any changed; `runLint` then prints the findings but does not log the run. Guard: this is I/O, so the model's `ReadCode` stays one snapshot and the tests in `test/` cover the check.

## Tell a real bug from a modeling error

When `check.sh` exits 1, find the `FAIL` line:

- `FAIL single` or `FAIL shared`: TLC found a double count. Read the trace in `results/tlc-<instance>.log`. Then drive the same steps by hand through the driver in `replay.mjs` (copy the F3 block). If the real code also double-counts, it is a real bug. If it does not, the model is wrong.
- `FAIL unlocked passes`: the invariant or the model lost the power to see overlapping runs. Fix the model.
- `FAIL replay`: the model and the real code disagree on `resolved`, `fixes` or the log length, or F2 or F3 came back. `results/replay.log` prints the first `mismatch spec=... impl=...` or the finding that came back. Check whether your change made a step do something the model does not, such as reading the log at a new point, or a new resolution rule. If you meant the change, update the model; otherwise the code has a bug.
- `FAIL a planted code bug was not caught`: the replay lost its power to see a broken step. Fix the replay, not the plant. `PLANT ... did not apply` means your change moved the plant's target text: update the plant in `plants.sh`.

## Update the verification for an intended change

1. Map your change to the model: `ReadCode` is taking the lock, `buildIndex` and `lint`; `ReadLog` is `readEvents` and `previousFindings`; `Append` is `resolveFindings`, `record` and the unlock. A new I/O point between them is a new step. Moving a step outside the lock breaks the `LOCKED` guard.
2. Change `event_log.qnt` and the matching handler in `replay.mjs` together.
3. Run `./check.sh` and read the exit code.
4. Run `memod verify verify-event-log` only after you have confirmed that the model describes the new code. A passing run records the code; it does not judge the model.

## What it does not cover

- One finding on one file (`b.ts`), whole-repo runs only, two worktrees, at most three runners, at most 14 steps.
- The model assumes each worktree has its own id. Copying a worktree's git dir by hand copies its id too.
- A deleted file in an `--only` run that does not name it: only a whole-repo run resolves the findings of a deleted file. This can only delay the count.
- A torn line in `events.jsonl` (an interrupted `record`): `readEvents` skips it, and so does the replay, but neither the model nor the replay writes one. A lost event can raise the count too: when a torn event held no F, a later run of that worktree reads an older event that still held F and resolves F again (model review, round 3).
- Edits during `buildIndex`: the model reads a worktree's code in one step. The code makes that true for logged runs by skipping a run whose files, source folders, untracked list or git index changed while it read them (F4). It watches the index file that git uses (`GIT_INDEX_FILE` included) and serves cached records only for regular files that git compares, never for assume-unchanged or skip-worktree entries, symlinks or submodules (model review, rounds 7 to 12; the review stopped after round 12 by the operator's choice). Two schedules are not seen: an edit that keeps a file's size, both change times and its inode (ordinary writes always change the change time), and a source file that appears and disappears within one run in a folder that holds no source file and is not a parent of one (model review, round 8).
- The index cache in `buildIndex` (`<git dir>/memod/index-cache.json`, keyed by path and git blob id). The model assumes `ReadCode` sees the current code; a stale cache entry would break that. `test/index-cache.test.ts` guards the cache, not this check.
- Other rules (boundary-violation, malformed-tag) and their outcomes, beyond the F6 case.
- stale-premise: lint looks up only the memos that changed files cite, and a failed `mem` lookup gives no finding. In both cases a missing stale-premise finding counts as `fixed` with no fix.
- `memod stats` output formatting, telemetry spans, and the `--only` path mapping (`repoPath`).
