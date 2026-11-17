# ADR 0009: Memod is a host tool

Date: 2026-11-17. Topic: [[fleet-tooling]].

## Context

A consumer's private memod dependency requires separate GitLab access for
each fresh install. A Boat gate and a CI install could not fetch that
repository. The operator chose to drop memod as a package dependency and
keep it as a host tool on 2026-11-17.

## Options

- Keep the dependency and provision an additional private Git credential.
- Install memod in each consumer's package lifecycle.
- Provision a checked built release once per host environment.

## Choice

Install a checked archive of the existing built release once per host.
Commands and hooks find `memod` on PATH. Commit and CI checks refuse a
missing command with a host-setup error. The edit hook remains advisory.
The maintainer records the release SHA, source SHA, and archive checksum.

ADR 0007 still governs built package creation. ADR 0008 still governs the
private release repository. This ADR supersedes ADR 0008's consequences
that consumer repositories pin and authenticate that private dependency.
Memod's own package manifest remains unchanged.

## Consequences

Consumer package installs no longer require memod repository access. The
host owner controls upgrades and public native parser dependencies. Each
OS and CPU needs a compatible installation. Node 24 or later is required.

Docker jobs mount the host installation read-only and set their PATH.
Boat images include the installation before tasks run. Hooks do not
install a missing tool or search package-local fallback paths.

A global installation can serve several repos, so its host receipt records
the exact installed source. The archive pins memod code; runtime dependency
ranges still require a resolved inventory or image digest for full identity.
