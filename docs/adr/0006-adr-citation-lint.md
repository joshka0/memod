# ADR 0006: Lint reports a `decided:` tag that cites a missing ADR

Date: 2026-11-14. Topic: [[memod-lint]].

## Context

A `decided:` tag often cites the ADR that holds the full reason, in free
text: `decided: ... because ... (adr-0004)`. memod's own source does this 26
times in 11 files. Nothing checks the citation. When an ADR file is renamed,
renumbered or removed, the tag keeps pointing at nothing, and an agent that
follows it finds no record.

The public project llp (Linked Literate Programming,
`github.com/ccheever/llp`) keeps pointers from code to document sections and
checks in CI that each pointer resolves.

A second tool, whygraph, already links a `decided:` tag to an ADR record at
build time. The tag's text names `adr-NNNN`, `ADR-NNNN` or `ADR NNNN`: the
letters all lower or all upper case, one `-` or one space, exactly four
digits, and neither side next to a letter, digit, `_` or `-`. A near match
(`ADR 4`, `Adr-0004`, `ADR-00041`, `madr-0004`) names nothing. If memod read
citations by another rule, the two tools would disagree on the first edge
case.

## Options

- A. No check. A broken citation stays silent until an agent follows it.
- B. A lint rule: each ADR number that a `decided:` tag cites must have a
  file `docs/adr/NNNN-<title>.md`.
- C. A link to a section of the ADR, as llp does (`adr-0004#choice`). It
  catches a renamed section as well, but needs a new tag syntax, a Markdown
  reader and a rule for what a section is; every one of the 26 citations
  would change.
- D. A graph edge from the tag to a document node in `memod graph`. It
  changes the output that other tools read (ADR 0003), and it reports
  nothing when a document is missing.

## Choice

B (operator decision, 2026-11-14), the rule `missing-adr`.

- Lint reports one `missing-adr` finding for each `decided:` tag, on a symbol
  or in a file header, and each ADR number its text cites, when the repo
  holds no ADR file with that number. It reads the citation by whygraph's
  rule above.
- An ADR file is a file `NNNN-<title>.md` directly in `docs/adr` under the
  folder lint runs in, read from the working tree as lint reads source. The
  folder is a constant in `src/adr-citations.pure.ts`: memod has no setting
  for a repo's folders, and this adds none. A repo with no `docs/adr` holds
  no ADR, so each citation in it is a finding.
- The finding is at the symbol's line and carries the symbol; a header tag's
  finding is at line 1. Its message names the number, the folder, and the two
  fixes: correct the number, or add the ADR.
- The rule runs on every file, changed or not, like `stale-verification`. It
  counts for the exit status, the event log and `memod stats` as the other
  rules do.
- The decision is in `lint` (a pure unit, `missingAdrFindings`); `runLint`
  reads the folder (`adrNumbers` in `src/repo.ts`) and passes the numbers in.

## Consequences

- A citation of the right number whose ADR no longer says what the tag
  claims is not caught.
- A citation in a plain comment, a string, a `pre:` or `post:` tag or a
  README is not read; only `decided:` tags are.
- An ADR kept outside `docs/adr` is not found, so a tag that cites it is a
  finding.
- A `decided:` tag on a Rust or Swift member, which lint does not read yet
  (ADR 0005), and a `decided:` tag in a first doc comment that has no
  `module:` tag (it is no file header), are not read.
- A tag that cites two missing ADRs gives two findings that share one
  `memod stats` key (rule, file, symbol), as two `stale-premise` findings in
  one file do: stats counts the pair as one raised finding.
- Two tags of one symbol that cite the same missing ADR give equal findings,
  and lint reports one.
- The ADR folder is not part of the index's stability check, so an ADR file
  that appears during a run can leave that run's findings out of date by one
  run.
- `LintInput` gains `adrNumbers`, and `lint` is a covered symbol of
  `verify-event-log`: its check runs again.
