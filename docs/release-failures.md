# Release branch: failure list

Contract: [ADR 0007](adr/0007-release-branch.md). An independent author turns
these cases into tests. No test under `test/` changes for this feature.
Each command runs from the repository root unless stated otherwise.

A refusal exits nonzero, prints its cause on stderr, prints no release id on
stdout, and leaves all refs, the checkout and its index unchanged. The command
removes its scratch folder on success and failure. Git objects written before
a failed ref update can remain unreachable. A successful command prints exactly one
full commit id and a newline on stdout. All other output goes to stderr.

## Source and failure handling

- R1. A tracked file has an unstaged change: refuse before building.
- R2. A staged change, including a staged deletion: refuse before building.
- R3. An untracked file, including one in a subfolder: refuse before building.
- R4. Only ignored `node_modules/` and `dist/` exist: allow release.
- R5. HEAD is not an ancestor of local `main`: refuse before building.
- R6. Local `main` is absent: refuse before building; do not use another ref.
- R7. Detached HEAD on `main`'s history: release that HEAD's source.
- R8. The build exits nonzero, or `pnpm` or the compiler is absent: refuse;
  leave `release` absent or at its previous id. No release commit is created.
- R9. Packing, extraction, manifest parsing, staging or commit creation
  fails: refuse; preserve the previous release ref and the checkout.
- R10. No git author identity: refuse at commit creation; preserve refs.
- R11. A command runs outside a git repo: refuse with the git error.
- R12. An ignored stale `dist/` includes an extra file: build from the source
  archive; that extra file does not enter the release.
- R13. Run from a subfolder: select the repository root, not the subfolder.
- R14. The source archive exceeds the child-process output buffer: archive
  directly to a file; release succeeds without buffering the archive in memory.

- R15. After a successful release, its printed scratch path does not exist.
  After a failed build or pack, its printed scratch path does not exist.
  Cleanup removes only the folder created by this run's `mkdtemp` call;
  an unrelated sibling scratch folder and the linked node_modules remain.

## Release history and package content

- H1. No `release` exists: create one parentless release commit. Its message
  names the version and full source id.
- H2. A previous release exists and source is new: create one commit with
  exactly that previous release as its sole parent; preserve older commits.
- H3. Run twice on one source: both runs print the same id; the second run
  makes no new commit, build or scratch folder.
- H4. Return to a source released before a newer source: print its original
  release id; leave the branch tip at the newer release.
- H5. Compare the tree with a fresh `pnpm pack` extraction of that source:
  the paths, bytes and executable bits match, except for `package.json`'s
  documented changes. Include pack's automatic README and license files.
  No source, test, lockfile, git metadata, dependency tree or staging index
  enters the release unless pack selects that path.
- H6. `package.json` has no `scripts` or `devDependencies`. It preserves
  `name`, `version`, `bin`, `files`, `engines`, `dependencies` and `type`.
  `memodSource` equals the full source commit id, not a branch name or the
  release id. The bin target exists and has its source executable mode.
- H7. Build one source independently with the same dependencies and tools:
  release tree ids match, even with different dates, scratch paths, parent
  releases and stale local output. Commit ids need not match.
- H8. Change Node, pnpm, tsrs, OS, installed dependencies, global git
  attributes, line-ending filters or pack configuration: these can change
  the tree. Record all versions and compare tree ids; a source id alone
  does not prove reproducibility across these environments.
- H9. Another publisher advances `release` before the ref update: refuse
  rather than overwrite that publisher. The other commit stays at the tip.
- H10. `release` is checked out in another worktree: publication must not
  leave that checkout inconsistent with its branch; refuse before writing.

## Consumer installs

For each manager, use a new git repo with a small tagged source file. Pin a
release commit as a git dependency. Run without memod's compiler on PATH,
without a trustedDependencies or allowBuilds entry, and without an install
script in memod. Save the install's output, exit status and CLI output.

- I1. bun install from an HTTP or HTTPS git URL: exit 0; no memod lifecycle
  script runs; bin link exists. Serve a local bare clone for the test: run
  `git clone --bare <source> <dir>/memod.git`, then
  `git -C <dir>/memod.git update-server-info`, then run
  `python3 -m http.server <port> --bind 127.0.0.1` in `<dir>`. Pin
  `git+http://127.0.0.1:<port>/memod.git#<release-commit>` and stop the server
  after the checks with its recorded PID.
- I2. pnpm install: the same result.
- I3. npm install: the same result.
- I5. For each manager, `node_modules/.bin/memod lint` exits 0 in the clean
  small repo. It can import oxc-parser and its platform package.
- I6. For each manager, stage a valid tagged edit and run
  `node_modules/.bin/memod hook pre-commit`: exit 0. Stage an untagged export:
  exit 1 with `untagged-export`. Hooks must use the installed copy.
- I7. After git obtains the local release, restrict network access to the
  registry, including with an empty dependency cache: all three installs
  succeed without fetching a compiler, source host or other build tool.
  A remote git dependency still needs its git host for initial retrieval.
- I8. Read the installed manifest: its memodSource is the pinned release's
  source; it has no scripts or dev dependencies. No `tsrs` is installed as
  a memod dependency. Inspect install logs for lifecycle output.
- I9. Reinstall each pinned dependency from an empty consumer dependency
  tree: the same version and source, working bin, lint and pre-commit hook.
- I10. A registry or platform package is unavailable: install fails with the
  manager's dependency error; the release needs no build permission workaround.
- I11. `pnpm install` in a development checkout of `main`: prepare still
  compiles `dist/`; development build and existing suite still pass.
- I12. A manager's cache holds a clone of the repository from an earlier
  install, and the pinned release commit is newer than that clone: the
  install still succeeds, for each manager. The source is a repository whose
  default branch is the release chain (ADR 0008). The same case with the
  release on a branch that is not the default one fails for bun; that is the
  planted fault for this item. Not yet a test: measured by hand (see
  "Package manager source rules").
- I13. The maintainer's local `release` is behind the release repository's
  default branch when the release command runs: the push of step 3 is
  refused as not fast-forward, and no ref of the release repository moves.
  After `git fetch releases main:release` the command builds on the fetched
  chain.

## Package manager source rules

- npm 12 defaults `allow-git` to `none`. I3 uses `--allow-git=root` for the
  direct dependency; this permits git retrieval and enables no install script.
- Bun 1.3.14 through sfw installs a release commit from an HTTP git source.
  The bin links to `../memod/dist/main.js`; lint and pre-commit run without
  a trustedDependencies entry. Bun does not resolve the tested `git+file:`
  or `git:` sources; I1 uses HTTP or HTTPS.
- Bun keeps one bare clone per repository in its install cache and updates
  it with a plain `git fetch`, which brings only the default branch. A
  release commit that is newer than the cached clone is then missing:
  `fatal: bad object <release-id>`, then `no commit matching "<release-id>"
  found for "memod" (but repository exists)`. Measured on 2026-11-15 with
  bun 1.3.14 (local HTTP source) and bun 1.4.2 (the GitLab remote, release
  `a62c89e`). With an empty cache the same install passes, and it passes
  from a warm cache when the release chain is the repository's default
  branch: measured on 2026-11-15 with bun 1.3.14 (local HTTP source) and
  with bun 1.4.2 on the GitLab release repository (release `a62c89e`
  installed first, then release `40e2c05` from the warm cache). pnpm 12.11.2
  and npm 12.0.2 are not known to have this limit; I12 is not yet a test.
