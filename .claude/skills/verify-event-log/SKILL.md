---
name: verify-event-log
description: Check memod's event-log counting promise (`memod stats` counts a resolved finding at most once per fix) with the Quint model in quint/event-log. Use when you change the lint branch of src/cli.ts, eventLog/readEvents/record, src/stats.pure.ts, or the duplicate-owner rule in src/lint.pure.ts.
---

# Verify the event-log counting promise

**Promise:** `memod stats` counts a resolved finding at most once per fix that really removed it.
**Harm if broken:** the resolution counts and the reused share overstate how many duplicates memod prevented, so the usage stats look better than memod is.

## When a change touches the verified code

Run this check when your diff changes any of these:

| File | What the check covers |
| --- | --- |
| `src/cli.ts` | `main` lint branch (order: `buildIndex`, `lint`, `readEvents`, `previousFindings`, `resolveFindings`, `record`), `eventLog`, `readEvents`, `record` |
| `src/stats.pure.ts` | `previousFindings`, `resolveFindings`, `summarize` |
| `src/lint.pure.ts` | the duplicate-owner rule in `lint` |
| `src/imports.pure.ts` | `importLinked` (decides `reused` and clears duplicate-owner) |

Sync commit: `76a5a89` (2026-11-09). The model describes the code at this commit. To see what changed since then:

```sh
git diff 76a5a89 -- src/cli.ts src/stats.pure.ts src/lint.pure.ts src/imports.pure.ts
```

## Run the check

```sh
cd quint/event-log && pnpm install --frozen-lockfile && ./check.sh
```

It needs Java 21 through `mise` (`mise exec java@temurin-21`). It runs in about 2.5 minutes, mostly the plants. Logs go to `quint/event-log/results/`.

| Exit | Meaning |
| --- | --- |
| 0 | Every check passes and no known finding is left. |
| 2 | Every check passes except the known findings it prints (F1 to F4 below). This is the expected result at the sync commit. |
| 1 | Something else failed. The line that starts with `FAIL` names the step and the log. |

What it runs:

1. `quint typecheck` on `event_log.qnt`.
2. TLC (`quint verify --backend tlc`, 2 workers, 2 GB) on three instances, up to 14 steps:
   - `single`: one worktree, one lint at a time. It must pass.
   - `worktrees`: two worktrees, lints never overlap. It fails on F3.
   - `shared`: two worktrees, two overlapping lints in worktree A. It fails on F1, and on F3 too.
3. `replay.mjs`: 2000 random model traces (seed 42) driven through the real `extractRecords`, `lint`, `previousFindings`, `resolveFindings` and `summarize`, with the log kept as JSON lines. The counts must agree at every step. It then drives the F1 and F3 counterexamples and the F2 and F4 cases through the real code.
4. `plants.sh`: 4 planted bugs in a scratch copy of `src/`. The replay must catch each one.

## Known findings at the sync commit

These are real bugs in the code. Do not weaken the model or the invariant to make them pass.

- **F1, overlapping lints.** Two lint runs in one worktree (for example the edit hook and pre-commit) count one fix twice. Steps: run A1 records F; the agent fixes F; A1 reads the fixed code and the log; A2 reads the fixed code and the log; A1 appends a resolution; A2 appends a second one. Cause: a run reads the log, then appends, and another run can do the same in between (`src/cli.ts`, `readEvents` then `record`).
- **F3, two worktrees, no overlap.** All worktrees of a clone share one log (`eventLog` uses the git common dir). Steps: A records F; A fixes F and records the resolution; B, still unfixed, records F; A lints again and resolves F a second time. Cause: `previousFindings` takes the latest event for the file from any worktree.
- **F2, repeated `owns` tag (outside the model).** When b.ts has the same `owns` tag twice, `lint` emits two identical findings, and one fix gives two resolutions while `raised` counts one. Cause: `lint` emits one finding per tag and `resolveFindings` resolves each previous entry (`src/lint.pure.ts` duplicate-owner loop, `src/stats.pure.ts` `resolveFindings`). This is pure logic, so `replay.mjs` checks it directly, not through the model.

- **F4, edit during `buildIndex` (outside the model).** `buildIndex` in `src/cli.ts` reads source files one at a time, so an edit during a run can give an index that never existed. Steps: b.ts and c.ts own the topic, and F is recorded on b.ts; the next run reads a.ts; the agent adds the tag to a.ts and removes it from c.ts; the run reads c.ts. F is present the whole time, but the run sees no duplicate and counts a resolution with no fix. The model treats `ReadCode` as one snapshot, which is not true while edits run; `replay.mjs` checks F4 directly.

When you fix F1, F2 or F3, `check.sh` stops printing it. The F4 check builds the mixed index itself, so it does not call `buildIndex` and still prints after a `buildIndex` fix. When you make `buildIndex` read one consistent snapshot, delete the F4 block in `replay.mjs` and its line in `check.sh`. When no known finding is left, `check.sh` exits 0.

## Tell a real bug from a modeling error

When `check.sh` exits 1:

- `FAIL single worktree`: TLC found a double count with one worktree and one lint at a time. Read the trace in `results/tlc-single.log`. Then replay the same steps by hand in `replay.mjs` (copy a `counterexamples` entry). If the real code also double-counts, it is a real bug. If it does not, the model is wrong.
- `FAIL replay`: the model and the real code disagree on `resolved`, `fixes` or the log length. `results/replay.log` prints the first `mismatch spec=... impl=...`. Check whether your change made a step do something the model does not, such as reading the log at a new point, or a new resolution rule. If you meant the change, update the model; otherwise the code has a bug.
- `FAIL ... the model is out of date`: TLC and the real code disagree on F1 or F3. Your change fixed or caused it in one of them only. Update the model to match the code.
- `FAIL a planted code bug was not caught`: the replay lost its power to see a broken step. Fix the replay, not the plant.

## Update the verification for an intended change

1. Map your change to the model: `ReadCode` is `buildIndex` and `lint`, `ReadLog` is `readEvents` and `previousFindings`, `Append` is `resolveFindings` and `record`. A new I/O point between them is a new step.
2. Change `event_log.qnt` and the matching handler in `replay.mjs` together.
3. When you fix F1, F2 or F3, keep its counterexample in `replay.mjs`: it must now print `absent`.
4. Run `./check.sh` and read the exit code.
5. Move the sync commit in this file forward only after you have confirmed that the model describes the code at the new commit.

## What it does not cover

- One finding on one file (`b.ts`), two worktrees, at most three runners, at most 14 steps.
- Deleting a file: a whole-repo run drops a deleted file from its scope, so its finding is not resolved. This can only lower the count, so it cannot break the promise.
- A torn line in `events.jsonl` (an interrupted `record`): `readEvents` skips it, and so does the replay, but neither the model nor the replay writes one. A lost event can raise the count too: with F3's shared log, a torn zero-resolution event lets a later run resolve F again (model review, round 3).
- Edits during `buildIndex`: the model reads a worktree's code in one step. F4 shows where that breaks.
- Other rules (untagged-export, boundary-violation) and their outcomes.
- `memod stats` output formatting, telemetry spans, and the `--only` path mapping (`repoPath`).
