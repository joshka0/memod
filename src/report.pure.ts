/**
 * module: [[memod-abstraction-report]]
 * boundary: pure
 * imports: ./types.ts, ./imports.pure.ts
 */
import { importLinked } from "./imports.pure.ts";
import type { CommitTouch, Index, Signal, Suggestion, SymbolRecord } from "./types.ts";

const MIN_SYMBOLS = 3;
const MIN_CO_CHANGE_COMMITS = 3;

/** `memod-parse-duration` → `memod-parse`; undefined when the prefix would be the scope alone. */
function siblingPrefix(topic: string): string | undefined {
  const parts = topic.split("-");
  return parts.length >= 3 ? parts.slice(0, -1).join("-") : undefined;
}

/**
 * owns: [[memod-abstraction-report]]
 * post: each abstraction Suggestion names at least three symbols from at least two files, and has at least two signals.
 * post: one split-concept Suggestion per topic owned in two or more files that import each other; it needs no second signal, and its evidence names the topic and the linked files.
 * post: sibling-topics groups owners whose topics share all but the last kebab part, beyond the scope.
 * post: shared-premise groups symbols that cite one memo ref.
 * post: co-change holds for a group when three or more commits touch the files of two or more of its members.
 * post: `evidence` lets a reader check the suggestion without running memod again.
 * decided: suggestions never fail a build because abstraction is a judgment call
 * decided: co-change is measured per file because mapping diff hunks to symbols at each commit costs more than this layer needs
 */
export function suggestAbstractions(index: Index, history: readonly CommitTouch[]): readonly Suggestion[] {
  const groups = new Map<string, { members: SymbolRecord[]; signals: Signal[]; evidence: string[] }>();
  const candidates: { signal: Signal; key: string; members: SymbolRecord[] }[] = [];

  const bySibling = new Map<string, SymbolRecord[]>();
  const byPremise = new Map<string, SymbolRecord[]>();
  for (const s of index.symbols)
    for (const t of s.tags) {
      if (t.kind === "owns") {
        const p = siblingPrefix(t.topic);
        if (p !== undefined) bySibling.set(p, [...(bySibling.get(p) ?? []), s]);
      }
      if (t.kind === "premise") byPremise.set(t.ref, [...(byPremise.get(t.ref) ?? []), s]);
    }
  for (const [p, m] of bySibling) candidates.push({ signal: "sibling-topics", key: `topic prefix ${p}`, members: m });
  for (const [r, m] of byPremise) candidates.push({ signal: "shared-premise", key: `premise ${r}`, members: m });

  for (const c of candidates) {
    const members = [...new Map(c.members.map((s) => [s.id, s])).values()].sort((a, b) => a.id.localeCompare(b.id));
    if (members.length < MIN_SYMBOLS || new Set(members.map((s) => s.file)).size < 2) continue;
    const key = members.map((s) => s.id).join("\n");
    const g = groups.get(key) ?? { members, signals: [], evidence: [] };
    g.signals.push(c.signal);
    g.evidence.push(c.key);
    groups.set(key, g);
  }

  const suggestions: Suggestion[] = [];
  for (const g of groups.values()) {
    const files = new Set(g.members.map((s) => s.file));
    const commits = history.filter((h) => h.files.filter((f) => files.has(f)).length >= 2).map((h) => h.sha);
    if (commits.length >= MIN_CO_CHANGE_COMMITS) {
      g.signals.push("co-change");
      g.evidence.push(...commits.map((sha) => `commit ${sha}`));
    }
    if (g.signals.length >= 2) suggestions.push({ signals: g.signals, symbols: g.members, evidence: g.evidence });
  }

  const owners = new Map<string, SymbolRecord[]>();
  for (const s of index.symbols)
    for (const t of s.tags) if (t.kind === "owns") owners.set(t.topic, [...(owners.get(t.topic) ?? []), s]);
  for (const [topic, members] of [...owners].sort(([a], [b]) => a.localeCompare(b))) {
    const files = [...new Set(members.map((s) => s.file))].sort();
    const linked = files.flatMap((a, i) => files.slice(i + 1).filter((b) => importLinked(index, a, b)).map((b) => `${a} <-> ${b}`));
    if (linked.length > 0)
      suggestions.push({ signals: ["split-concept"], symbols: members, evidence: [`topic [[${topic}]] split across import-linked files`, ...linked] });
  }
  return suggestions;
}
