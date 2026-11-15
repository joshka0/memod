# ADR 0008: Releases live in their own repository

Date: 2026-11-15. Topic: [[memod-release]].

## Context

ADR 0007 publishes built packages as commits of a `release` branch. The
first release (`a62c89e`) did not install with bun on a machine whose bun
cache held an earlier clone of memod. bun keeps one bare clone per
repository and updates it with a plain `git fetch`, which brings only the
default branch. A release commit on any other branch is then missing: `no
commit matching "<id>" found for "memod" (but repository exists)`. Measured
with bun 1.3.14 and bun 1.4.2. pnpm 12.11.2 and npm 12.0.2 install the
commit. A consumer must not need to delete a manager's cache before a bump.

## Options

- A repository for releases, whose default branch is the release chain.
  Measured: bun resolves a later release from a warm cache.
- Make `release` the default branch of this repository. A fresh clone then
  checks out the built package, and tools that expect `main` change.
- Record each release in `main`'s history with a merge that keeps `main`'s
  files. `main` gains a merge commit and the built files per release.
- Publish to a package registry. Every consumer needs a registry token.
- Leave it. A bun user deletes bun's cached clone before each bump.

## Choice

The operator chose a repository for releases on 2026-11-15:
`joshka0/memod-release` (private, on GitLab, shared runners off). Its
default branch `main` is the release chain that `scripts/release.mjs`
builds on the maintainer's local `release` branch. The script is unchanged.
The maintainer fetches that branch before a release and pushes it after:
`git fetch releases main:release`, then `git push releases release:main`.
This repository holds no `release` branch.

## Consequences

- Consumers pin `git+https://gitlab.com/joshka0/memod-release.git#<commit>`.
  A pin of this repository's old `release` branch does not resolve.
- Measured on 2026-11-15 on the GitLab remote with bun 1.4.2: release
  `a62c89e` installed first, then release `40e2c05` installed from the warm
  cache. This is a manual measurement; failure item I12 is not yet a test.
- The release repository holds only built packages. Source, issues and
  merge requests stay here. `memodSource` in a release's `package.json`
  names the source commit.
- A consumer, a CI job or a machine needs read access to two repositories
  where it needed one.
- A maintainer whose local `release` is behind gets a refused push, not a
  forked chain (failure item I13).
