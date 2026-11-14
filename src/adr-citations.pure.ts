/**
 * module: [[memod-lint]]
 * boundary: pure
 * imports: ./types.ts
 */
import type { Finding, Index } from "./types.ts";

/**
 * The folder, under the repo root that lint runs in, that holds a repo's ADR files.
 * owns: [[memod-adr-citations]]
 * decided: one fixed folder, not a setting, because memod has no per-repo folder setting and `docs/adr` is where ADR files of every repo that uses memod and whygraph live; a repo that keeps ADRs elsewhere has no ADR to cite (adr-0006)
 */
export const ADR_DIR = "docs/adr";

/** `adr-0004`, `ADR-0004` or `ADR 0004`: exactly four digits, not inside a longer word or number. The same rule whygraph reads. */
const CITATION = /(?<![A-Za-z0-9_-])(?:ADR|adr)[- ](\d{4})(?![A-Za-z0-9_-])/g;

/** `0004-title.md`: four digits, a `-`, a non-empty title, `.md`. */
const ADR_FILE = /^(\d{4})-.+\.md$/;

/**
 * owns: [[memod-adr-citations]]
 * post: the four-digit number of an ADR file name `NNNN-<title>.md`; undefined for any other name (`4-title.md`, `0004.md`, `0004-title.txt`, `00041-title.md`).
 */
export function adrNumberOf(fileName: string): string | undefined {
  return ADR_FILE.exec(fileName)?.[1];
}

/**
 * owns: [[memod-adr-citations]]
 * post: the ADR numbers that `text` cites, in order of first appearance, each once: `adr-NNNN`, `ADR-NNNN` or `ADR NNNN` (the letters all lower or all upper case, one `-` or one space, exactly four digits, and neither side next to a letter, digit, `_` or `-`).
 * post: a near match is no citation: `ADR 4`, `Adr-0004`, `ADR-00041`, `madr-0004`, `adr_0004`.
 * decided: the same citation rule as whygraph's, because the two tools must agree on which ADR a tag names, or lint passes a tag that whygraph cannot link
 */
export function citedAdrs(text: string): readonly string[] {
  return [...new Set([...text.matchAll(CITATION)].map((m) => m[1]!))];
}

/**
 * owns: [[memod-adr-citations]]
 * post: one `missing-adr` finding per `decided` tag, on a symbol or in a file header, and per ADR number its text (`<what> because <why>`) cites, when `present` lacks the number; none otherwise.
 * post: the finding is at the symbol's line and carries `symbol`; a header tag's finding is at line 1 of the file, with no symbol.
 * post: its message names the number, `ADR_DIR`, and the two fixes: correct the number, or add `ADR_DIR/NNNN-<title>.md`.
 * post: members (Rust and Swift declarations inside a container) and tags in plain comments or strings are not read.
 */
export function missingAdrFindings(index: Index, present: ReadonlySet<string>): readonly Finding[] {
  const findings: Finding[] = [];
  const check = (tags: Index["symbols"][number]["tags"], file: string, line: number, subject: string, symbol: string | undefined): void => {
    for (const t of tags) {
      if (t.kind !== "decided") continue;
      for (const n of citedAdrs(`${t.what} because ${t.because}`)) {
        if (present.has(n)) continue;
        findings.push({
          rule: "missing-adr",
          file,
          line,
          ...(symbol === undefined ? {} : { symbol }),
          message: `${subject} cites adr-${n} in a decided tag, but ${ADR_DIR} holds no ${n}-<title>.md; correct the number, or add ${ADR_DIR}/${n}-<title>.md`,
        });
      }
    }
  };
  for (const s of index.symbols) check(s.tags, s.file, s.line, s.symbol, s.symbol);
  for (const f of index.files) check(f.header?.tags ?? [], f.file, 1, "module", undefined);
  return findings;
}
