// Model of memod's lint event log (src/cli.ts `main` lint branch, src/stats.pure.ts).
//
// Promise under check: `memod stats` counts a resolved finding at most once per fix.
// One duplicate-owner finding F on file b.ts. Each worktree has its own code;
// every worktree of a clone appends to ONE log, because cli.ts `eventLog()` puts
// events.jsonl in the git COMMON dir. Each event carries the worktree's id.
// A lint run is three steps in the code:
//   ReadCode = withLintLock + buildIndex() + lint()                     (cli.ts runLint: lock, snapshot the code)
//   ReadLog  = readEvents() + previousFindings(.., worktree)            (cli.ts runLint: snapshot the log)
//   Append   = resolveFindings() + appendFileSync(eventLog()) + unlock  (cli.ts record(): count and write)
// Edits, and runs in other worktrees, can happen between any two of them.
module event_log {
  // Lint runs that can be in flight; B1 runs in worktree B, the rest in A.
  const RUNNERS: Set[str]
  // True: withLintLock holds one lock per worktree from ReadCode to Append.
  const LOCKED: bool
  pure def worktree(r: str): str = if (r == "B1") "B" else "A"
  pure val MAX_STEPS = 14

  // 0 = no earlier event for b.ts, 1 = F absent, 2 = F present
  type Seen = int
  // 0 = idle, 1 = code read, 2 = code and log read
  type Phase = int

  var present: str -> bool                // F present in the worktree's code
  var log: List[(str, bool)]              // (worktree, F present), per appended event, in append order
  var pending: str -> (Phase, bool, Seen) // runner -> (phase, code has F, previous event)
  var resolved: int                       // resolutions of F that stats would count
  var fixes: int                          // edits that removed F from some worktree's code
  var steps: int

  action init = all {
    present' = Set("A", "B").mapBy(_ => true),
    log' = List(),
    pending' = RUNNERS.mapBy(_ => (0, false, 0)),
    resolved' = 0,
    fixes' = 0,
    steps' = 0,
  }

  // An agent edits b.ts so it calls the owner instead of copying it, or deletes b.ts.
  // Every run is a whole-repo run, so its event also covers a deleted b.ts (previousFindings, `e.wholeRepo ||`).
  action Fix(w: str): bool = all {
    present.get(w),
    present' = present.set(w, false),
    fixes' = fixes + 1,
    log' = log, pending' = pending, resolved' = resolved,
  }

  // An edit brings the copy back (also after a delete).
  action Break(w: str): bool = all {
    not(present.get(w)),
    present' = present.set(w, true),
    fixes' = fixes, log' = log, pending' = pending, resolved' = resolved,
  }

  // previousFindings: the latest event (append order) from worktree w; each one checked b.ts, present or deleted.
  pure def lastSeen(l: List[(str, bool)], w: str): Seen =
    l.foldl(0, (acc, e) => if (e._1 != w) acc else if (e._2) 2 else 1)

  action ReadCode(r: str): bool = all {
    pending.get(r)._1 == 0,
    not(LOCKED) or RUNNERS.forall(o => worktree(o) != worktree(r) or pending.get(o)._1 == 0),
    pending' = pending.set(r, (1, present.get(worktree(r)), 0)),
    present' = present, log' = log, resolved' = resolved, fixes' = fixes,
  }

  action ReadLog(r: str): bool = {
    val p = pending.get(r)
    all {
      p._1 == 1,
      pending' = pending.set(r, (2, p._2, lastSeen(log, worktree(r)))),
      present' = present, log' = log, resolved' = resolved, fixes' = fixes,
    }
  }

  // resolveFindings: a previous F that the current run no longer sees counts once.
  action Append(r: str): bool = {
    val p = pending.get(r)
    all {
      p._1 == 2,
      resolved' = if (p._3 == 2 and not(p._2)) resolved + 1 else resolved,
      log' = log.append((worktree(r), p._2)),
      pending' = pending.set(r, (0, false, 0)),
      present' = present, fixes' = fixes,
    }
  }

  action step = all {
    steps < MAX_STEPS,
    steps' = steps + 1,
    any {
      nondet w = Set("A", "B").oneOf()
      any { Fix(w), Break(w) },
      nondet r = RUNNERS.oneOf()
      any { ReadCode(r), ReadLog(r), Append(r) },
    },
  }

  // Each counted resolution matches a fix that really removed F.
  val CountedOncePerFix = resolved <= fixes

  action tick(a: bool): bool = all { a, steps' = steps + 1 }
  action check(ok: bool): bool = all { assert(ok), present' = present, log' = log, pending' = pending, resolved' = resolved, fixes' = fixes, steps' = steps }

  // F3 at 0f67695: B's run put F back as the latest event; with per-worktree events it no longer counts.
  run worktreesTest =
    init
      .then(tick(ReadCode("A1"))).then(tick(ReadLog("A1"))).then(tick(Append("A1")))
      .then(tick(Fix("A")))
      .then(tick(ReadCode("A1"))).then(tick(ReadLog("A1"))).then(tick(Append("A1")))
      .then(tick(ReadCode("B1"))).then(tick(ReadLog("B1"))).then(tick(Append("B1")))
      .then(tick(ReadCode("A1"))).then(tick(ReadLog("A1"))).then(tick(Append("A1")))
      .then(check(resolved == 1 and fixes == 1))
}

// The code: two lints at once in worktree A, worktree B shares the log.
module shared {
  import event_log(RUNNERS = Set("A1", "A2", "B1"), LOCKED = true).* from "./event_log"
}

// One worktree, one run: the simplest case.
module single {
  import event_log(RUNNERS = Set("A1"), LOCKED = true).* from "./event_log"
}

// Without withLintLock (F1 at 0f67695). It must fail, or the invariant cannot see an overlap.
module unlocked {
  import event_log(RUNNERS = Set("A1", "A2"), LOCKED = false).* from "./event_log"
}
