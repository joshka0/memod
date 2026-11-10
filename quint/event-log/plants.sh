#!/usr/bin/env bash
# Each plant breaks memod's real code in a scratch copy of src/; the replay must fail on it.
# Exit 0 when every plant is caught, 1 otherwise.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
scratch=$(mktemp -d)
trap 'rm -rf "${scratch:?}"' EXIT
caught=0; total=0
plant() { # name file old new
  total=$((total + 1))
  rm -rf "${scratch:?}/src" && cp -R ../../src "$scratch/src"
  python3 - "$scratch/src/$2" "$3" "$4" <<'PY' || { echo "PLANT $1 did not apply"; return; }
import sys
p, old, new = sys.argv[1:]
s = open(p).read()
assert s.count(old) == 1, f"{old!r} found {s.count(old)} times"
open(p, "w").write(s.replace(old, new))
PY
  if MEMOD_SRC="$scratch/src" TRACES="${TRACES:-2000}" node replay.mjs >/dev/null 2>&1; then
    echo "MISSED $1"
  else
    echo "caught $1"; caught=$((caught + 1))
  fi
}
plant first-event-not-latest stats.pure.ts 'events.findLast((e) => e.worktree' 'events.find((e) => e.worktree'
plant deleted-file-counts-again stats.pure.ts '(e.wholeRepo || e.scope.includes(file))' 'e.scope.includes(file)'
plant other-worktree-counts stats.pure.ts 'events.findLast((e) => e.worktree === worktree && ' 'events.findLast((e) => '
plant repeated-tag-twice lint.pure.ts 'const unique = [...new Map(' 'const unique = findings; void [...new Map('
plant still-present-counts stats.pure.ts 'if (still.has(key(f))) continue;' ''
plant import-does-not-clear lint.pure.ts '!importLinked(index, s.file, f)' 'true'
plant unrun-rule-counts-as-fix stats.pure.ts 'if (holdsInCode(f, index)) continue;' ''
plant stats-double-adds stats.pure.ts 'byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;' 'byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 2;'
echo "plants caught: $caught/$total"
[ "$caught" -eq "$total" ]
