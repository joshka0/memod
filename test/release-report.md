<!-- Audit: R1–R15/H1–H10 -> release.test.ts; I1–I3/I5–I11 -> release-install/run.mjs; plants -> release-plants.mjs. I7 uncovered; H8 partial; I4 absent. -->
# Release test evidence

> [!abstract] Answer
> All 2,098 suite tests pass. Consumer checks pass for Bun, pnpm and npm. All 12 planted faults are caught.

**What changed**: Independent release tests, consumer checks and mutation checks now live under `test/`.

**Why it matters**: The checks run the real release command, packed package and installed CLI.

**The catch**: I7 is uncovered. H8 covers one environment and changed git attributes, not the full environment matrix.

**Next**: The parent can use these checks on `release-branch`. No production file changed.

## Contract and coverage

- Governing records: `docs/release-failures.md`, `docs/adr/0007-release-branch.md`, README setup step 1 and Release.
- 35 listed items: 33 fully covered, H8 partly covered, I7 uncovered. I4 does not exist.
- The suite adds 25 tests, named R1–R15 and H1–H10. R15 extends the brief’s R1–R14 range.
- No product/contract disagreement remains in the checks that ran.
- An initial H6 test compared generated bin mode with `src/main.ts`. That source path was incorrect.
- H6 now compares a tracked executable bin with the same source path. H5 checks generated bin mode against fresh pack output.
- Initial HTTP failures came from inherited alternate object paths. A complete bare clone fixes the fixture.
- The final HTTP source uses `git clone --bare --no-local`, then `git update-server-info`.
- Initial nested commands selected global pnpm 10.28.2. Pinned pnpm 12.11.2 now comes first on PATH.

## Verification

| Check | Exit | Result |
| --- | --- | --- |
| `pnpm build` | 0 | tsrs build passed |
| `systemd-run --user --scope -q -p MemoryMax=6G -p CPUQuota=400% pnpm test` | 0 | 2098 passed, 0 failed; 194.956 seconds |
| `node dist/main.js lint` | 0 | No findings |
| `node test/release-install/run.mjs` | 0 | 19 checks passed; I7 reported uncovered per manager |
| `node test/release-plants.mjs` | 0 | 12/12 faults caught; each baseline and restoration passed |
| Focused R6 and H6 reruns | 0 | Corrected fixtures passed |
| Focused H8 rerun | 0 | Full local environment record saved |

Full suite wall time is the test runner’s `duration_ms`. Build inputs under `src/` did not change.

## Consumer results

| Manager | Install | I5 lint | I6 hooks | I8 manifest | I9 reinstall | I10 unavailable registry | I7 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bun 1.3.14 | I1: pass, exit 0 | I5: pass, exit 0 | I6: pass, exit 0 | I8: pass, exit 0 | I9: pass, exit 0 | I10: pass, exit 1 | not covered |
| pnpm 12.11.2 | I2: pass, exit 0 | I5: pass, exit 0 | I6: pass, exit 0 | I8: pass, exit 0 | I9: pass, exit 0 | I10: pass, exit 1 | not covered |
| npm 12.0.2 | I3: pass, exit 0 | I5: pass, exit 0 | I6: pass, exit 0 | I8: pass, exit 0 | I9: pass, exit 0 | I10: pass, exit 1 | not covered |

- I6 records exit 0 for a valid tagged edit and exit 1 with `untagged-export` for an untagged export.
- I10 expects dependency retrieval to fail. Exit 1 is a passing verdict for that case.
- I11: development install runs prepare, emits `dist/`, builds, and passes all 2,073 existing tests.
- I11’s development clone predates this test commit. The final main-clone suite includes all 25 new tests.
- I7: `unshare -Urn true` exits 1 outside the sandbox: `write failed /proc/self/uid_map: Operation not permitted`.
- Empty caches and install logs do not prove registry-only network access.
- No compiler is on the consumer PATH. No build trust entry or memod lifecycle script is present.
- The runner records commands, statuses, logs and verdicts in `test/release-install/report.json`.
- HTTP server PID 1519704 stopped: True. Scratch removed: True.

## Planted faults

| Fault | Test | First failing assertion |
| --- | --- | --- |
| dirty-tree-accepted | R1 | command must refuse |
| outside-main-accepted | R5 | command must refuse |
| repeat-makes-commit | H3 | repeat returns original id |
| previous-release-not-parent | H2 | previous release is sole parent |
| scripts-remain | H5 | packed manifest has exactly the documented changes |
| devDependencies-remain | H5 | packed manifest has exactly the documented changes |
| source-is-branch | H5 | packed manifest has exactly the documented changes |
| source-is-release-id | H2 | new release identifies the new source |
| outside-packed-set | H5 | packed paths bytes and modes |
| stale-local-dist | R12 | stale dist is absent |
| ref-moves-on-build-failure | R8 | refusal preserves refs, checkout and index |
| scratch-left-behind | R15 | scratch removed: /tmp/memod-release-tests-b7Q7rJ/tmp/memod-release-s7tEfz |

- Every plant records baseline exit 0, planted exit 1, and restored exit 0.
- `test/release-install/plants.json` retains each planted TAP log and its first assertion.
- The release-id provenance plant writes a prior release id. A commit cannot embed its own id without a hash fixed point.

## H8 local environment

```json
{
  "node": "v26.5.1",
  "pnpm": "12.11.2",
  "tsrs": "Version 7.1.0-beta (tsrs 0.23.0-ts7.1.0-beta, microsoft/TypeScript@3e9236361fa9)",
  "os": "linux-x64-7.0.0-38-generic",
  "git": "git version 2.53.0",
  "installedParser": "0.157.0",
  "dependencies": {
    "oxc-parser": "^0.157.0"
  },
  "lock": "207d8d0170e51ace7c401c7378bfaa12bbfd05a622f68b0e29c90c1c740854d5",
  "trees": [
    "7390e6152045052fbbd084b05760a1522fe79a12",
    "bfd544903d0962f3fe31e256b6e2d0e783c54a87"
  ]
}
```

- Changing global git attributes changes the release tree even with the same source commit.
- Different Node, pnpm, tsrs, OS, dependency versions, line-ending filters and pack configurations remain untested.

## Cleanup and retained evidence

- No `/tmp/memod-release-tests-*` or `/tmp/memod-release-plants-*` scratch root remains.
- Each scratch clone, dependency cache, consumer tree and bare server clone is removed by its owner test.
- No process or server created by these checks remains running.
- The following `/tmp/memod-release-*` paths predate this task. These tests created none of them.

```text
/tmp/memod-release-9HyaQW
/tmp/memod-release-DXhAYO
/tmp/memod-release-author-http-hook.log
/tmp/memod-release-author-http-install.log
/tmp/memod-release-author-http-lint.log
/tmp/memod-release-author-http.log
/tmp/memod-release-author-http.pid
/tmp/memod-release-author-report.md
/tmp/memod-release-build.log
/tmp/memod-release-bun-exec.trace
/tmp/memod-release-bun-fresh-install.log
/tmp/memod-release-bun-git-install.log
/tmp/memod-release-bun-install.log
/tmp/memod-release-bun-strace.log
/tmp/memod-release-bun-trace.log
/tmp/memod-release-cleanup-build.log
/tmp/memod-release-cleanup-failure.stderr
/tmp/memod-release-cleanup-failure.stdout
/tmp/memod-release-cleanup-id
/tmp/memod-release-cleanup-repeat-id
/tmp/memod-release-cleanup-repeat.log
/tmp/memod-release-coZtVV
/tmp/memod-release-final-build.log
/tmp/memod-release-final-bun-install.log
/tmp/memod-release-final-id
/tmp/memod-release-final-npm-fresh-install.log
/tmp/memod-release-final-npm-hook.log
/tmp/memod-release-final-npm-install.log
/tmp/memod-release-final-npm-lint.log
/tmp/memod-release-final-npm-version.log
/tmp/memod-release-final-pnpm-hook.log
/tmp/memod-release-final-pnpm-install.log
/tmp/memod-release-final-pnpm-lint.log
/tmp/memod-release-final-pnpm-version.log
/tmp/memod-release-final-repeat-id
/tmp/memod-release-final-repeat.log
/tmp/memod-release-git-daemon.pid
/tmp/memod-release-id
/tmp/memod-release-non-main.stderr
/tmp/memod-release-non-main.stdout
/tmp/memod-release-npm-allowed-install.log
/tmp/memod-release-npm-install.log
/tmp/memod-release-pnpm-install.log
/tmp/memod-release-repeat-id
/tmp/memod-release-repeat.log
/tmp/memod-release-rulings-npm-install.log
/tmp/memod-release-rulings-pnpm-install.log
/tmp/memod-release-rulings-report.md
/tmp/memod-release-rulings-suite.log
/tmp/memod-release-suite.log
```

- Retained task evidence: `/tmp/heron-release-suite.log`, `/tmp/heron-release-focused.tap`, `/tmp/heron-release-plants.log`, `/tmp/heron-release-install.log`, `/tmp/heron-release-env.log`.
- `test/release-install/report.json` and `plants.json` are retained and ignored by the folder’s `.gitignore`.
- Fleet memory and the summary command are unavailable here. This report stays inside the brief’s allowed `test/` scope.

[[memod-release]]
