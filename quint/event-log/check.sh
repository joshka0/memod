#!/usr/bin/env bash
# Checks memod's event-log counting promise (event_log.qnt) against src/.
# Exit 0: every check passes and no known finding is left.
# Exit 2: every check passes except the known finding F4 (see SKILL.md).
# Exit 1: any other failure: a double count, the model and the code disagree, a fixed finding came back, a plant was missed, or a tool failed.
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
for instance in single shared; do
  v=$(verdict "$instance") || exit 1
  [ "$v" = pass ] || { echo "FAIL $instance: the model double-counts (results/tlc-$instance.log)"; exit 1; }
  echo "ok   $instance: CountedOncePerFix holds"
done
unlocked=$(verdict unlocked) || exit 1
[ "$unlocked" = violated ] || { echo "FAIL unlocked passes: the invariant cannot see overlapping runs (results/tlc-unlocked.log)"; exit 1; }
echo "ok   unlocked: without withLintLock, TLC finds the double count"

node replay.mjs >results/replay.log 2>&1 || { cat results/replay.log; echo "FAIL replay: real code and model disagree, or a fixed finding came back (results/replay.log)"; exit 1; }
echo "ok   $(grep '^replay ok' results/replay.log); F2 and F3 stay fixed"

known=()
# F4: outside the model; buildIndex reads files one at a time.
if grep -q "^F4 reproduced" results/replay.log; then known+=(F4); echo "F4   edit during buildIndex: a resolution with no fix (results/replay.log)"; fi

./plants.sh >results/plants.log 2>&1 || { cat results/plants.log; echo "FAIL a planted code bug was not caught"; exit 1; }
echo "ok   $(tail -1 results/plants.log)"
[ "${#known[@]}" -gt 0 ] && { echo "known findings: ${known[*]}"; exit 2; }
exit 0
