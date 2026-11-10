import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { BROKEN, CLEAN, kt, postEdit, preCommit } from "./kotlin-lint-support.ts";
import { findings, git, makeRepo, memod, write } from "./support.ts";
import { MANIFEST, edit, manifestJson, manifestOf, repoWith } from "./verified-support.ts";

const K = "app/src/main/kotlin/com/example/";

describe("K37: hooks", () => {
  /** The Claude project the edit hook runs in: a throwaway repo, so runs never reach memod's own event log. */
  const project = makeRepo({});
  after(() => project.cleanup());

  it("K37: the edit hook advises on an edited .kt file with findings, and exits 0", () => {
    const r = postEdit(project.dir, `${K}Broken.kt`, BROKEN);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(out.hookSpecificOutput.additionalContext, /Broken\.kt:4 {2}malformed-tag/);
  });

  it("K37: the edit hook prints nothing for a clean .kt file, and for an edited .kts script", () => {
    const clean = postEdit(project.dir, `${K}Clean.kt`, CLEAN);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout, "");
    const script = postEdit(project.dir, "app/build.gradle.kts", BROKEN);
    assert.equal(script.status, 0, script.stderr);
    assert.equal(script.stdout, "");
  });

  it("K37: pre-commit blocks a commit when a staged .kt file has a finding, and says which", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { [`${K}Broken.kt`]: BROKEN });
      git(repo.dir, "add", `${K}Broken.kt`);
      const r = preCommit(repo.dir);
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /app\/src\/main\/kotlin\/com\/example\/Broken\.kt:4 {2}malformed-tag/);
    } finally {
      repo.cleanup();
    }
  });

  it("K37: pre-commit passes when the staged .kt files are clean, and ignores a broken .kt that is not staged and a staged .kts", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { [`${K}Broken.kt`]: BROKEN, [`${K}Clean.kt`]: CLEAN, "settings.gradle.kts": BROKEN });
      git(repo.dir, "add", `${K}Clean.kt`, "settings.gradle.kts");
      const r = preCommit(repo.dir);
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });
});

describe("K38: memod verify on a Kotlin declaration", () => {
  const LEDGER = `${K}Ledger.kt`;
  const SOURCE = kt(
    "package com.example.books",
    "",
    "/**",
    " * owns: [[x-books-net-position]]",
    " * verified: ledger-proof",
    " */",
    "fun balance(deposits: List<Int>, fees: List<Int>): Int {",
    "    return deposits.sum() - fees.sum()",
    "}",
    "",
    "/**",
    " * owns: [[x-books-entry-tally]]",
    " */",
    "fun audit(entries: List<String>): Int = entries.size",
  );

  it("K38: verify records the tagged declaration; an edit of another declaration is clean, an edit of its body gives stale-verification at its keyword line", () => {
    const repo = repoWith({ [LEDGER]: SOURCE, [MANIFEST]: manifestOf("true") });
    const v = memod(repo.dir, "verify", "ledger-proof");
    assert.equal(v.status, 0, v.stdout + v.stderr);
    const covered = manifestJson(repo.dir)["ledger-proof"]!.covered;
    assert.deepEqual(Object.keys(covered), [`${LEDGER}#balance`]);
    assert.match(covered[`${LEDGER}#balance`]!, /^[0-9a-f]+$/);

    git(repo.dir, "add", "-A");
    git(repo.dir, "commit", "-q", "-m", "verified");
    const clean = memod(repo.dir, "lint");
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);

    edit(repo.dir, LEDGER, "entries.size", "entries.size + 1");
    const other = memod(repo.dir, "lint");
    assert.equal(other.status, 0, other.stdout + other.stderr);

    edit(repo.dir, LEDGER, "deposits.sum() - fees.sum()", "deposits.sum() + fees.sum()");
    const stale = memod(repo.dir, "lint");
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.deepEqual(findings(stale.stdout).map((f) => [f.rule, f.file, f.line]), [["stale-verification", LEDGER, 7]]);
  });
});

describe("K39: memod view on .kt files", () => {
  interface Candidate {
    components: { id: string; label: string; sublabel?: string }[];
    connections: { from: string; to: string }[];
  }
  const repo = makeRepo({
    [`${K}ui/ProfileScreen.kt`]: kt(
      "package com.example.ui",
      "",
      "import androidx.compose.runtime.Composable",
      "import com.example.data.UserRepository as Users",
      "import com.example.theme.*",
      "import com.example.missing.*",
      "import kotlinx.coroutines.flow.Flow",
      "",
      "@Composable",
      "fun ProfileScreen(users: Users): Flow<Int> = TODO()",
    ),
    [`${K}data/Repositories.kt`]: kt("package com.example.data", "", "class UserRepository"),
    [`${K}theme/Theme.kt`]: kt("package com.example.theme", "", "object AppTheme"),
  });
  const run = memod(repo.dir, "view", "Shop map", "map.json");
  const c = JSON.parse(run.stdout) as Candidate;
  const labelOf = (id: string) => c.components.find((x) => x.id === id)?.label;
  after(() => repo.cleanup());

  it("K39: one connection from a file to each file that declares a name it imports, whatever the path, and one to each package no file declares", () => {
    assert.equal(run.status, 0, run.stderr);
    const edges = c.connections.map((e) => `${labelOf(e.from)} -> ${labelOf(e.to)}`).sort();
    assert.deepEqual(
      edges,
      [
        "ProfileScreen.kt -> Repositories.kt",
        "ProfileScreen.kt -> Theme.kt",
        "ProfileScreen.kt -> androidx.compose.runtime.Composable",
        "ProfileScreen.kt -> com.example.missing.*",
        "ProfileScreen.kt -> kotlinx.coroutines.flow.Flow",
      ].sort(),
    );
  });

  it("K39: a name that no file declares is a package node, and a name a file declares is not", () => {
    const packages = c.components.filter((x) => x.sublabel === "package").map((x) => x.label);
    assert.deepEqual(packages, ["androidx.compose.runtime.Composable", "com.example.missing.*", "kotlinx.coroutines.flow.Flow"]);
    assert.deepEqual(c.components.filter((x) => x.sublabel !== "package").map((x) => x.label).sort(), ["ProfileScreen.kt", "Repositories.kt", "Theme.kt"]);
  });
});
