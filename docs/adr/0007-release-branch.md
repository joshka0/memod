# ADR 0007: Install builds from the release branch

Date: 2026-11-14. Topic: [[memod-release]].

Status: changed by [ADR 0008](0008-release-repository.md) on 2026-11-15. The
release chain and the script stay; the chain is published as the default
branch of its own repository, not as a branch of this one.

## Context

Commit `0e8099c` records the old decision: `package.json` runs `tsrs` in
`prepare` so a git dependency ships JavaScript. Node does not strip types
inside `node_modules`. The compiler is a dev dependency.

pnpm, bun and npm treat a git dependency's `prepare` differently. pnpm
installs dev dependencies before preparation. A fresh bun install, including
`--force`, left memod without `dist/` and without its bin link. In another
environment, bun reported `prepare script from "memod" exited with 127`
because `tsrs` was absent. The shared pre-commit hook then blocked commits.
A consumer must not need a compiler or permission to run install scripts.

## Options

- Keep building in `prepare`. Consumer installs depend on lifecycle behavior.
- Commit `dist/` on `main`. Each source edit also changes generated files.
- Keep built packages on a release branch. Maintainers build once.
- Publish a registry package. This needs registry publishing and credentials.

## Choice

The operator chose a release branch on 2026-11-14. This replaces the consumer
install policy in commit `0e8099c` and the README's source-commit pin.
`main` retains `prepare` for development installs.

`scripts/release.mjs` archives a clean source commit on local `main`'s
history, links the checkout's installed dependencies, and runs `pnpm pack`.
Packing runs `prepare`. The release tree is the extracted package, with
`package.json` amended to remove scripts and dev dependencies and to record
`memodSource`. The previous release commit is its parent. A repeated source
returns its existing release commit. The branch advances only after packing
succeeds, with a compare-and-swap update to protect another publisher.

## Consequences

- After a merge that consumers need, a maintainer runs the release command
  and pushes `release` (since ADR 0008: to the release repository's default
  branch). Consumers pin that release commit, not a `main` commit.
- `git show <release-commit>:package.json` gives `memodSource`, the exact
  source commit. The release commit message also names the source and version.
- Release builds use the installed dependencies. Use the pinned pnpm and
  compiler and install from the lockfile. Tool versions and dependency state
  can change the tree; a source id alone does not pin the build environment.
- The command removes its scratch folder in a `finally` block on success
  and failure. The source checkout and its index stay intact.
- A failed publication can leave unreachable git objects but changes no ref.
  A failed build creates no release commit. A repeat creates no scratch folder.
- The release manifest keeps runtime dependencies, module type, bin, files,
  engines, name and version. No memod lifecycle script runs in consumers.

## Found after the merge (2026-11-15)

The first release (`a62c89e`, from `400600c`) does not install with bun on a
machine whose bun cache holds an earlier clone of memod: bun fetches only the
default branch into that clone, and the release commit is on `release`. With
an empty cache it installs. The premise of the choice, that a commit on a
branch other than the default one resolves for every manager, is false for
bun. The tests used an empty cache and did not show it. The operator chose a
repository for releases on 2026-11-15 (ADR 0008).
