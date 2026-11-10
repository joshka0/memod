/**
 * module: [[memod-usage-stats]]
 * boundary: pure
 * imports: ./types.ts, ./imports.pure.ts
 * decided: memod measures itself by how findings are resolved, because a reused owner proves a prevented duplicate and a renamed topic suggests noise
 */
import { importLinked } from "./imports.pure.ts";
import type { Finding, Index } from "./types.ts";

export type Outcome = "reused" | "renamed" | "removed" | "tagged" | "fixed";

export interface Resolution {
  readonly rule: Finding["rule"];
  readonly file: string;
  readonly symbol: string | undefined;
  readonly topic: string | undefined;
  readonly outcome: Outcome;
}

/** One `memod lint` run, as stored in the event log. */
export interface LintEvent {
  readonly at: string;
  readonly memodVersion: string;
  /** Random id of the worktree that ran lint; every worktree of a clone appends to one log. Absent in events written before 2026-11-09. */
  readonly worktree?: string;
  /** Files the run checked: all indexed files, or the `--only` files. */
  readonly scope: readonly string[];
  /** True when the run checked every indexed file, not an `--only` list. */
  readonly wholeRepo: boolean;
  readonly durationMs: number;
  readonly findings: readonly Finding[];
  readonly resolved: readonly Resolution[];
  readonly exports: number;
  readonly tagged: number;
}

const key = (f: { rule: string; file: string; symbol?: string | undefined; topic?: string | undefined; message?: string }) =>
  `${f.rule}\u0000${f.file}\u0000${f.symbol ?? ""}\u0000${f.topic ?? ""}`;

/**
 * owns: [[memod-usage-stats]]
 * post: for each file in `scope`, the findings of the latest event from `worktree` that checked that file; files no such event checked contribute nothing.
 * post: a whole-repo event checked every file, also a file that did not exist then; an `--only` event checked only its scope.
 * post: when `wholeRepo` is true, files that are absent from `scope` but hold a finding in an earlier event of `worktree` count too, so a deleted file resolves its findings once.
 * decided: a deleted file resolves its findings because deleting the copy is the usual fix of a duplicate (kemdash actor.ts, 2026-11-09: the dedupe logged no resolution)
 * decided: only the same worktree's events count, because another worktree's code can still hold a finding that this worktree fixed (Quint finding F3, 2026-11-09)
 */
export function previousFindings(events: readonly LintEvent[], scope: readonly string[], worktree: string, wholeRepo: boolean): readonly Finding[] {
  const out: Finding[] = [];
  const files = new Set(scope);
  if (wholeRepo) for (const e of events) if (e.worktree === worktree) for (const f of e.findings) files.add(f.file);
  for (const file of files) {
    const last = events.findLast((e) => e.worktree === worktree && (e.wholeRepo || e.scope.includes(file)));
    if (last !== undefined) out.push(...last.findings.filter((f) => f.file === file));
  }
  return out;
}

/**
 * owns: [[memod-usage-stats]]
 * post: one Resolution per previous finding that is absent from `current`; findings still present are not resolved.
 * post: duplicate-owner outcome is `removed` when the symbol is gone, `renamed` when it no longer owns the topic, `reused` when its file now imports a file that owns the topic, else `fixed`.
 * post: untagged-export outcome is `removed` when the symbol is gone, `tagged` when it now owns a topic, else `fixed`; every other rule is `fixed`.
 */
export function resolveFindings(previous: readonly Finding[], current: readonly Finding[], index: Index): readonly Resolution[] {
  const still = new Set(current.map(key));
  const resolutions: Resolution[] = [];
  for (const f of previous) {
    if (still.has(key(f))) continue;
    const sym = index.symbols.find((s) => s.file === f.file && s.symbol === f.symbol);
    const owns = sym?.tags.flatMap((t) => (t.kind === "owns" ? [t.topic as string] : [])) ?? [];
    let outcome: Outcome = "fixed";
    if (f.rule === "duplicate-owner") {
      if (sym === undefined) outcome = "removed";
      else if (!owns.includes(f.topic ?? "")) outcome = "renamed";
      else {
        const ownerFiles = index.symbols
          .filter((s) => s.file !== f.file && s.tags.some((t) => t.kind === "owns" && t.topic === f.topic))
          .map((s) => s.file);
        if (ownerFiles.some((o) => importLinked(index, f.file, o))) outcome = "reused";
      }
    } else if (f.rule === "untagged-export") {
      outcome = sym === undefined ? "removed" : owns.length > 0 ? "tagged" : "fixed";
    }
    resolutions.push({ rule: f.rule, file: f.file, symbol: f.symbol, topic: f.topic, outcome });
  }
  return resolutions;
}

export interface Stats {
  readonly runs: number;
  /** Distinct findings ever raised, per rule. */
  readonly raised: Readonly<Record<string, number>>;
  /** Resolutions per rule, then per outcome. */
  readonly resolved: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** reused / (reused + renamed) for duplicate-owner; undefined before the first of either. */
  readonly reusedShare: number | undefined;
  readonly medianMs: number | undefined;
  /** tagged / exports of the latest whole-repo run; undefined before one. */
  readonly coverage: number | undefined;
}

/**
 * owns: [[memod-usage-stats]]
 * post: `raised` counts each distinct finding (rule, file, symbol, topic) once, however many runs repeat it.
 * post: `resolved` and `reusedShare` count only events that carry a worktree id.
 * decided: resolutions in events without a worktree id are not counted, because memod before 2026-11-09 could log one fix twice (Quint findings F1 to F3)
 * post: `reusedShare` is reused / (reused + renamed) over duplicate-owner resolutions.
 * post: `coverage` is tagged / exports of the latest event with `wholeRepo` true.
 */
export function summarize(events: readonly LintEvent[]): Stats {
  const raised: Record<string, Set<string>> = {};
  const resolved: Record<string, Record<string, number>> = {};
  for (const e of events) {
    for (const f of e.findings) (raised[f.rule] ??= new Set()).add(key(f));
    if (e.worktree === undefined) continue;
    for (const r of e.resolved) {
      const byOutcome = (resolved[r.rule] ??= {});
      byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
    }
  }
  const dup = resolved["duplicate-owner"] ?? {};
  const reused = dup["reused"] ?? 0;
  const renamed = dup["renamed"] ?? 0;
  const times = events.map((e) => e.durationMs).sort((a, b) => a - b);
  const whole = events.findLast((e) => e.wholeRepo);
  return {
    runs: events.length,
    raised: Object.fromEntries(Object.entries(raised).map(([r, s]) => [r, s.size])),
    resolved,
    reusedShare: reused + renamed > 0 ? reused / (reused + renamed) : undefined,
    medianMs: times.length > 0 ? times[Math.floor((times.length - 1) / 2)] : undefined,
    coverage: whole !== undefined && whole.exports > 0 ? whole.tagged / whole.exports : undefined,
  };
}
