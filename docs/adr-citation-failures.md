# ADR citation lint: failure list

The rule `missing-adr` ([ADR 0006](adr/0006-adr-citation-lint.md)) reports a
`decided:` tag that cites an ADR which the repo does not hold. Each item is a
way the rule can fail or give a wrong answer. An independent author turns
each item into a test. Each item names an input and the result a user sees.

Terms: a repo is a git repo made with the test helpers, with the named files
committed unless an item says otherwise. An ADR file `docs/adr/0004-x.md`
"holds ADR 0004". "Cites" means the text of a `decided:` tag, `<what> because
<why>`, contains the citation. The message of a finding for number `0004` is
`<subject> cites adr-0004 in a decided tag, but docs/adr holds no
0004-<title>.md; correct the number, or add docs/adr/0004-<title>.md`, where
`<subject>` is the symbol's name, or `module` for a file header. "A finding
at `f:n`" means `memod lint` prints a line that starts `f:n  missing-adr  `.

## Citation forms

- A1. A symbol's tag `decided: x because y (adr-0004)` in `src/a.ts` at line
  5, with no ADR 0004: exit 1, one finding at `src/a.ts:5` with the symbol
  name as subject and number 0004.
- A2. `ADR-0004` in the tag: the same finding.
- A3. `ADR 0004` in the tag: the same finding.
- A4. `adr 0004` (all lower case, a space): the same finding.
- A5. The citation in the `what` part (`decided: adr-0004 says x because y`):
  the same finding.
- A6. The citation at the very start or the very end of the tag's text, with
  nothing before or after it: the same finding.
- A7. The citation followed by `.`, `,`, `;`, `)` or `:`, and preceded by `(`
  or a space: the same finding. (`adr-0004.` ends a sentence.)
- A8. The ADR exists (`docs/adr/0004-x.md`): no finding, for each of A1 to A7.

## Near matches

Each is a repo whose `decided:` tag holds the text, with no ADR of that
number (and none of the number it looks like). No finding, exit 0.

- N1. `ADR 4` and `adr-4`.
- N2. `Adr-0004`, `aDR-0004`, `ADr-0004` (mixed case).
- N3. `ADR-00041` (five digits) and `ADR-000` (three digits).
- N4. `madr-0004`, `xadr-0004`, `1adr-0004` (a letter or digit before).
- N5. `adr_0004`, `adr--0004`, `adr  0004` (two spaces), `adr0004`, `adr:0004`.
- N6. `adr-0004-x`, `adr-0004x`, `adr-0004_x`, `adr-0004-` (a letter, digit,
  `_` or `-` after).
- N7. `-adr-0004`, `_adr-0004` (`-` or `_` before).
- N8. A near match beside a real citation: `ADR 4 and adr-0004` with no ADR
  0004 gives one finding for 0004 only.
- N9. `ADR-0004` where the digits are not ASCII (Arabic-Indic `٠٠٠٤`):
  no finding.

## What counts as one finding

- F1. One tag that cites `adr-0001` (present) and `adr-0007` (missing): one
  finding, for 0007.
- F2. One tag that cites `adr-0007` and `adr-0008`, both missing: two
  findings at the same line, in the order the tag cites them.
- F3. One tag that cites `adr-0007` three times, in different forms: one
  finding.
- F4. Two symbols, each with a tag that cites missing `adr-0007`: two
  findings, one at each symbol's line.
- F5. One symbol with two `decided:` tags that cite the same missing
  `adr-0007`: one finding (lint drops equal findings). Two tags that cite
  `adr-0007` and `adr-0008`: two findings.
- F6. A file header tag (first doc comment, with `module:`) that cites
  missing `adr-0009`: one finding at line 1 of the file, with subject
  `module`, and no symbol on the finding.
- F7. A header tag and a symbol tag in one file that cite the same missing
  number: two findings, one at line 1 and one at the symbol.
- F8. A tag on an exported type, an interface, a type alias, a `const`, a
  class: each is a symbol, and gives a finding.
- F9. A tag that has no `because` is a `malformed-tag` (existing rule), and
  gives no `missing-adr` finding: a citation in its text is not read.
- F10. A `pre:`, `post:`, `owns:` or `module:` tag that contains `adr-0007`:
  no finding. Only `decided:` is read.
- F11. A first doc comment with a `decided:` tag but no `module:` tag is no
  file header, so its tags are read by no rule: no finding.

## The ADR folder

- D1. A repo with no `docs/adr` folder: each citation is a finding; exit 1.
- D2. `docs/adr` exists and is empty: the same.
- D3. `docs/adr` is a file, not a folder: the same, no crash.
- D4. ADR files only elsewhere (`adr/0004-x.md`, `doc/adr/0004-x.md`,
  `docs/decisions/0004-x.md`, `docs/adr/sub/0004-x.md`): a citation of 0004
  is a finding.
- D5. `docs/adr/4-title.md`, `docs/adr/04-title.md`, `docs/adr/00041-title.md`:
  each holds no ADR 0004; a citation of 0004 is a finding.
- D6. `docs/adr/0004.md` and `docs/adr/0004-.md` (no title), and
  `docs/adr/0004-title.txt`, `docs/adr/0004-title.md.bak`,
  `docs/adr/0004-title.MD`: each holds no ADR 0004.
- D7. `docs/adr/0004-title.md` holds ADR 0004; so does a title with dots,
  spaces or digits (`0004-the.v2 plan.md`).
- D8. A directory named `docs/adr/0004-x.md`: no ADR 0004.
- D9. Two files with one number (`0004-a.md`, `0004-b.md`): ADR 0004 is held;
  no finding about the duplicate.
- D10. A file `docs/adr/0004-x.md` that is untracked (not added) or ignored
  by `.gitignore`: it counts, because lint reads the working tree. A tracked
  ADR file deleted from the working tree does not count.
- D11. An ADR file named `0005-x.md` holds only 0005: a citation of 0004 is a
  finding.
- D12. The ADR file is added after a run: the next run no longer reports it.
  The ADR file is removed: the next run reports each citation of it.
- D13. Lint run from a subfolder of the repo: the folder is read as lint
  reads source (relative to the folder lint runs in); state in the test
  which folder it runs in. (Open: see Open.)

## Languages

Each case: the language's tag form cites a missing `adr-0007`, exit 1, one
finding at the symbol's line (header: line 1). The same tag with ADR 0007
present gives no finding.

- L1. TypeScript and JavaScript (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`,
  `.jsx`, `.mjs`, `.cjs`): a symbol and a `module:` header.
- L2. Elixir (`.ex`): a `@doc` of a function, a `@moduledoc` header, and a
  `#` comment above a `defp`.
- L3. Kotlin (`.kt`): a `/** */` of a declaration, and a header.
- L4. Rust (`.rs`): `///` of a top-level `pub` item, and a `//!` header.
- L5. Swift (`.swift`): `///` of a top-level declaration, and a `///`
  header.
- L6. Zig (`.zig`): `///` of a `pub` declaration, and a `//!` header.
- L7. A tag on a Rust or Swift member (a method in an `impl`, an `extension`)
  that cites a missing ADR: no finding (lint reads no member's tags).
- L8. A tag whose text spans the language's comment markers (`*` prefix in
  `/** */`, `///` prefix): the prefix does not stop a citation or join one:
  `adr-` at the end of one line and `0007` at the start of the next is not a
  citation (a tag is one line).

## Plain comments and strings

- P1. `// decided: x because adr-0007` (a line comment), `/* ... */`, and a
  `#` comment in TypeScript: no finding.
- P2. A string or template literal that holds `decided: x because adr-0007`
  or `adr-0007`: no finding.
- P3. `adr-0007` in the prose line of a doc comment, outside any tag: no
  finding.
- P4. `adr-0007` in `README.md`, in an ADR file, or in a `.json` file: no
  finding.
- P5. A file that does not parse (a `parse-error` finding): that finding only.

## Scope, exit status, event log and stats

- S1. The rule runs on every indexed file, changed or not: a clean worktree
  (everything committed) still prints the finding.
- S2. `memod lint --only src/a.ts` prints the findings of `src/a.ts` only,
  and a repo with a citation in `src/b.ts` exits 0 for it.
- S3. A test file, a `.d.ts` file and a file under `dist/` that hold a
  `decided:` tag with a missing citation on a symbol the index holds: a
  finding (the rule has no exemption). In a `.d.ts` file that is an
  `interface`, a `type` or a `declare const`. A function declared with no
  body (`export declare function f(): void;`) is no symbol in the index, in
  a `.d.ts` file or any other, so no rule reads its tags: no finding (see
  Open). A copied app's files are not indexed: no finding.
- S4. Exit status: 1 when the only finding is `missing-adr`; 0 after the
  number is corrected or the ADR is added.
- S5. The pre-commit hook exits 1 when a staged source file holds a missing
  citation, and prints the finding; the edit hook (`memod hook claude`) puts
  the finding in `additionalContext` and exits 0. Neither prints the topic
  help.
- S6. The event log: a run that finds it appends an event whose `findings`
  hold it, with rule `missing-adr`, the file, the line and the symbol.
- S7. `memod stats` after one such run prints `missing-adr: raised 1`.
- S8. After the citation is corrected (or the ADR added) and lint runs
  again, the finding is resolved once, with outcome `fixed`: `missing-adr:
  raised 1, resolved fixed 1`. A third run adds no resolution.
- S9. The symbol is deleted, or the tag removed: the finding is resolved
  once, outcome `fixed` (the outcome is `removed` only for duplicate-owner
  and untagged-export).
- S10. Two findings of one symbol (F2) share one `memod stats` key (rule,
  file, symbol, topic): `raised` counts one. State this in the test so a
  change shows.
- S11. A whole-repo run after an `--only` run does not count a resolution
  with no edit (the rule runs in both).
- S12. The finding dedupe holds when a doc comment repeats the tag.

## Determinism

- R1. Two runs on the same repo print the same bytes.
- R2. The same files created in a different order print the same bytes.
- R3. Findings sort by file, line, then rule, as the other rules do; two
  `missing-adr` findings at one line keep the order of the tag's citations.
- R4. The index cache (second run, warm cache) prints the same findings as
  the first: the rule reads tags from the cache and the folder fresh, so an
  ADR file added between runs changes the result with no file edit.

## Other rules do not change

- X1. A repo with no `decided:` citation prints the same output and exit
  status as before, for every other rule.
- X2. `memod graph` prints the same bytes as before the rule, with or without
  a missing citation; `memod graph` exits 0 on a repo with a missing
  citation.
- X3. `memod topics`, `report`, `uses`, `path`, `history` print the same.
- X4. This repo: `memod lint` finds no `missing-adr` (every citation
  resolves).

## Open

- Whether lint should read the ADR folder relative to the repo root when lint
  runs in a subfolder (D13): the other source reads are relative to the
  folder lint runs in, so the rule follows them.
- Whether a Rust or Swift member's `decided:` tag, and a `decided:` tag in a
  first comment with no `module:` tag, should be read: lint reads neither
  yet.
- Whether the `memod stats` key should hold the finding's text, so two
  missing ADRs in one symbol count as two (S10).
- A function declared with no body (`export declare function f(): void;`)
  gets no symbol in the index, so its tags are read by no lint rule and the
  graph does not hold it (measured 2026-11-14 on this branch: an `interface`,
  a `type` and a `declare const` in the same `.d.ts` file each give a
  finding, the declared function gives none). That is a gap of the index,
  older than this rule, and S3 states it; closing it is a change to the
  extractor with its own failure items.
