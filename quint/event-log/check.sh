#!/usr/bin/env bash
# Checks memod's event-log counting promise (event_log.qnt) against src/.
# Exit 0: every check passes and no known finding is left.
# Exit 2: every check passes except the known findings F1 to F4 it prints (see SKILL.md).
# Exit 1: any other failure: the model and the code disagree, a plant was missed, or a tool failed.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
mkdir -p results
quint=node_modules/.bin/quint
tlc() { mise exec java@temurin-21 -- "$quint" verify --backend tlc --tlc-config tlc.json --main "$1" --invariant CountedOncePerFix event_log.qnt >"results/tlc-$1.log" 2>&1; }
# verdict <instance>: prints pass or violated; exits 1 on a TLC error.
verdict() {
  if tlc "$1"; then echo pass
  elif grep -q "found a counterexample" "results/tlc-$1.log"; then echo violated
  else echo "FAIL TLC run for $1 (results/tlc-$1.log)" >&2; exit 1; fi
}

"$quint" typecheck event_log.qnt || { echo "FAIL typecheck"; exit 1; }
single=$(verdict single) || exit 1
[ "$single" = pass ] || { echo "FAIL single worktree: a sequential lint run double-counts (results/tlc-single.log)"; exit 1; }
echo "ok   single worktree, one lint at a time: CountedOncePerFix holds"
worktrees=$(verdict worktrees) || exit 1
shared=$(verdict shared) || exit 1

node replay.mjs >results/replay.log 2>&1 || { echo "FAIL replay: real code and model disagree (results/replay.log)"; exit 1; }
echo "ok   $(grep '^replay ok' results/replay.log)"
reproduced() { grep -q "^$1 reproduced" results/replay.log; }

known=()
# F3: two worktrees, lints never overlap.
if [ "$worktrees" = violated ]; then
  reproduced F3 || { echo "FAIL TLC finds F3 but the real code does not reproduce it (results/replay.log)"; exit 1; }
  known+=(F3); echo "F3   two worktrees, sequential lints: one fix counted twice (results/tlc-worktrees.log)"
elif reproduced F3; then echo "FAIL real code reproduces F3 but TLC passes worktrees: the model is out of date"; exit 1
fi
# F1: overlapping lints. The shared instance also holds F3's behavior, so it passes only when both are fixed.
if reproduced F1; then
  [ "$shared" = violated ] || { echo "FAIL real code reproduces F1 but TLC passes shared: the model is out of date"; exit 1; }
  known+=(F1); echo "F1   overlapping lints in one worktree: one fix counted twice (results/tlc-shared.log)"
elif [ "$shared" = violated ] && [ "$worktrees" = pass ]; then
  echo "FAIL TLC finds a shared-log double count that the real code does not reproduce (results/tlc-shared.log)"; exit 1
fi
# F2: outside the model; pure code, no concurrency.
if reproduced F2; then known+=(F2); echo "F2   repeated owns tag: one fix counted twice (results/replay.log)"; fi
# F4: outside the model; buildIndex reads files one at a time.
if reproduced F4; then known+=(F4); echo "F4   edit during buildIndex: a resolution with no fix (results/replay.log)"; fi

./plants.sh >results/plants.log 2>&1 || { cat results/plants.log; echo "FAIL a planted code bug was not caught"; exit 1; }
echo "ok   $(tail -1 results/plants.log)"
[ "${#known[@]}" -gt 0 ] && { echo "known findings: ${known[*]}"; exit 2; }
exit 0
