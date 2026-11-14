/**
 * module: [[memod-lint]]
 * boundary: pure
 * imports: ./types.ts, ./imports.pure.ts, ./adr-citations.pure.ts
 */
import { missingAdrFindings } from "./adr-citations.pure.ts";
import { importLinked } from "./imports.pure.ts";
import type { Checks, Finding, Index, MemoRef, TopicSlug } from "./types.ts";

const EXEMPT = [
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /\.d\.[cm]?ts$/,
  /(^|\/)(test|tests|__tests__|e2e|fixtures|dist|build|generated)\//,
  /(^|\/)(Tests|benches|androidTest)\//,
  /Tests?\.(swift|kt)$/,
];

/**
 * owns: [[memod-lint]]
 * post: false for test files (`*.test.*`, `*.spec.*`, `*Test.swift`, `*Tests.swift`, `*Test.kt`, `*Tests.kt`, or under test/, tests/, Tests/, androidTest/, benches/, __tests__/, e2e/, fixtures/), declaration files (`.d.ts`), and output under dist/, build/ or generated/; true for every other path.
 * decided: tags are required on all source, not only pure units, because duplicated logic is as likely in I/O code
 */
export function requiresTags(file: string): boolean {
  return !EXEMPT.some((re) => re.test(file));
}

/** Lowercase words of a name: `runChat` and `run_chat` give run, chat. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== "")
    .map((w) => w.toLowerCase());
}

/**
 * owns: [[memod-lint]]
 * post: true when `topic` ends with all of the symbol's words (`runChat` owning `[[x-chat-run-chat]]`); for a one-word symbol, only when the topic word before it is a word of the file's base name (`style.ts` `style` owning `[[x-style-style]]`, not `slug` owning `[[x-slug]]`).
 * decided: flag topics named after the symbol because no second owner can share them, so duplicate-owner never fires (kemdash, 2026-11-09: 35 of 147 topics)
 */
export function isFillerTopic(file: string, symbol: string, topic: string): boolean {
  const sym = words(symbol);
  const parts = topic.split("-");
  if (sym.length === 0 || parts.slice(-sym.length).join("-") !== sym.join("-")) return false;
  if (sym.length >= 2) return true;
  const base = words((file.split("/").at(-1) ?? file).replace(/(\.(pure|test|spec|d))?\.[^.]+$/, ""));
  return parts.length > 1 && base.includes(parts[parts.length - 2]!);
}

export interface LintInput {
  readonly index: Index;
  /** Memo refs that fleet memory marks superseded or stale. */
  readonly changedPremises: ReadonlySet<MemoRef>;
  /** Files changed relative to the base. Untagged-export applies only to these. */
  readonly changedFiles: ReadonlySet<string>;
  /** The content of `memod.checks.json`; empty when the repo has none. */
  readonly checks: Checks;
  /** The numbers of the ADR files the repo holds: `0004` for `docs/adr/0004-<title>.md`. */
  readonly adrNumbers: ReadonlySet<string>;
}

/**
 * owns: [[memod-lint]]
 * post: every problem in the Index is a finding.
 * post: duplicate-owner on an owner when another file owns the same topic and neither file imports the other.
 * decided: owners in import-linked files are not duplicates because one builds on the other; report shows them as split-concept (kemdash spike, 2026-11-09: 4 of 4 collisions were layering)
 * post: stale-premise when a symbol or header cites a ref in `changedPremises`.
 * post: untagged-export when an exported value in a changed file has no `owns` tag, unless `requiresTags` exempts the file; pure and I/O files alike.
 * decided: exported types need no owns tag because a topic on every props or options type pushes agents to write filler topics; an owns tag on a type still counts
 * post: filler-topic when a symbol in such a changed file owns a topic that `isFillerTopic` flags.
 * post: stale-verification on a symbol tagged `verified: <check>` whose `codeHash` differs from the hash that `checks` holds for it, or that `checks` does not hold; in every file, changed or not.
 * post: stale-verification at line 1 of its file for a symbol that `checks` holds for a check but that is gone or no longer carries that tag.
 * post: malformed-tag on a symbol whose `verified` tag names a check that `checks` does not hold.
 * decided: covered code that leaves a check is a finding because moved or deleted code is how a model silently stops describing the code
 * post: boundary-violation when a pure file imports a specifier its header does not list, type-only imports included.
 * post: missing-adr for each decided tag, on a symbol or in a file header, and each ADR number its text cites that `adrNumbers` lacks, in every file, changed or not; see `missingAdrFindings`.
 * post: duplicate-owner findings carry `symbol` and `topic`; untagged-export findings carry `symbol`.
 * post: no two findings are equal, even when a comment repeats a tag.
 * post: findings are sorted by file, line, then rule, so output is stable.
 * decided: one topic may have several owners in one file because a pair such as parse and format is one concept
 * verified: verify-event-log
 */
export function lint(input: LintInput): readonly Finding[] {
  const { index, changedPremises, changedFiles, checks, adrNumbers } = input;
  const findings: Finding[] = [...index.problems, ...missingAdrFindings(index, adrNumbers)];

  const ownerFiles = new Map<TopicSlug, Set<string>>();
  for (const s of index.symbols)
    for (const t of s.tags)
      if (t.kind === "owns") ownerFiles.set(t.topic, (ownerFiles.get(t.topic) ?? new Set()).add(s.file));

  for (const s of index.symbols) {
    for (const t of s.tags) {
      if (t.kind === "owns") {
        const others = [...ownerFiles.get(t.topic)!].filter((f) => f !== s.file && !importLinked(index, s.file, f)).sort();
        if (others.length > 0) {
          findings.push({
            rule: "duplicate-owner",
            file: s.file,
            line: s.line,
            symbol: s.symbol,
            topic: t.topic,
            message: `${s.symbol} owns [[${t.topic}]], also owned in ${others.join(", ")}`,
          });
        }
      }
      if (t.kind === "premise" && changedPremises.has(t.ref))
        findings.push({ rule: "stale-premise", file: s.file, line: s.line, message: `${s.symbol} rests on changed memo ${t.ref}` });
    }
  }

  const tagged = new Set<string>();
  for (const s of index.symbols) {
    for (const t of s.tags) {
      if (t.kind !== "verified") continue;
      const check = checks[t.check];
      if (check === undefined) {
        findings.push({ rule: "malformed-tag", file: s.file, line: s.line, symbol: s.symbol, message: `verified: names ${t.check}, which memod.checks.json does not hold` });
        continue;
      }
      tagged.add(`${t.check}\u0000${s.id}`);
      const recorded = check.covered[s.id];
      if (recorded === s.codeHash) continue;
      const what = recorded === undefined ? "is not recorded for" : "changed since";
      findings.push({
        rule: "stale-verification",
        file: s.file,
        line: s.line,
        symbol: s.symbol,
        message: `${s.symbol} ${what} the last passing run of ${t.check}; follow the ${t.check} skill, then run \`memod verify ${t.check}\``,
      });
    }
  }
  for (const [name, check] of Object.entries(checks)) {
    for (const id of Object.keys(check.covered)) {
      if (tagged.has(`${name}\u0000${id}`)) continue;
      const at = id.lastIndexOf("#");
      findings.push({
        rule: "stale-verification",
        file: id.slice(0, at),
        line: 1,
        symbol: id.slice(at + 1),
        message: `${id.slice(at + 1)} is recorded for ${name} but is gone or has no \`verified: ${name}\` tag; follow the ${name} skill, then run \`memod verify ${name}\``,
      });
    }
  }

  for (const f of index.files) {
    const h = f.header;
    if (h !== undefined) {
      for (const t of h.tags)
        if (t.kind === "premise" && changedPremises.has(t.ref))
          findings.push({ rule: "stale-premise", file: f.file, line: 1, message: `module rests on changed memo ${t.ref}` });
      if (h.pure)
        for (const i of f.imports)
          if (!h.allowedImports.includes(i.specifier))
            findings.push({
              rule: "boundary-violation",
              file: f.file,
              line: i.line,
              message: `pure module imports ${i.specifier}, which its header does not list`,
            });
    }
    if (!changedFiles.has(f.file) || !requiresTags(f.file)) continue;
    for (const s of index.symbols)
      if (s.file === f.file && s.exported && s.typeOnly !== true && !s.tags.some((t) => t.kind === "owns"))
        findings.push({ rule: "untagged-export", file: s.file, line: s.line, symbol: s.symbol, message: `export ${s.symbol} has no owns: [[topic]]` });
    for (const s of index.symbols)
      if (s.file === f.file)
        for (const t of s.tags)
          if (t.kind === "owns" && isFillerTopic(s.file, s.symbol, t.topic))
            findings.push({
              rule: "filler-topic",
              file: s.file,
              line: s.line,
              symbol: s.symbol,
              topic: t.topic,
              message: `${s.symbol} owns [[${t.topic}]], which only repeats the file and symbol name; name the concept, so other code that does the same can share the topic`,
            });
  }

  // A tag repeated in one comment must not raise its finding twice (Quint finding F2, 2026-11-09).
  const unique = [...new Map(findings.map((f) => [JSON.stringify([f.rule, f.file, f.line, f.symbol, f.topic, f.message]), f])).values()];
  return unique.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}
