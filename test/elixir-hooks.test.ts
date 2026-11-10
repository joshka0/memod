import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { BROKEN, CLEAN, lines, postEdit, preCommit } from "./elixir-lint-support.ts";
import { findings, git, makeRepo, memod, write } from "./support.ts";
import { MANIFEST, edit, manifestJson, manifestOf, repoWith } from "./verified-support.ts";

describe("E42: hooks", () => {
  /** The Claude project the edit hook runs in: a throwaway repo, so runs never reach memod's own event log. */
  const project = makeRepo({});
  after(() => project.cleanup());

  it("E42: the edit hook advises on an edited .ex file with findings, and exits 0", () => {
    const r = postEdit(project.dir, "lib/broken.ex", BROKEN);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(out.hookSpecificOutput.additionalContext, /broken\.ex:3 {2}malformed-tag/);
  });

  it("E42: the edit hook prints nothing for a clean .ex file, and for an edited .exs file", () => {
    const clean = postEdit(project.dir, "lib/clean.ex", CLEAN);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout, "");
    const script = postEdit(project.dir, "priv/repo/seeds.exs", BROKEN);
    assert.equal(script.status, 0, script.stderr);
    assert.equal(script.stdout, "");
  });

  it("E42: pre-commit blocks a commit when a staged .ex file has a finding, and says which", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { "lib/broken.ex": BROKEN });
      git(repo.dir, "add", "lib/broken.ex");
      const r = preCommit(repo.dir);
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /lib\/broken\.ex:3 {2}malformed-tag/);
    } finally {
      repo.cleanup();
    }
  });

  it("E42: pre-commit passes when the staged .ex files are clean, and ignores a broken .ex that is not staged and a staged .exs", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { "lib/broken.ex": BROKEN, "lib/clean.ex": CLEAN, "test/broken_test.exs": BROKEN });
      git(repo.dir, "add", "lib/clean.ex", "test/broken_test.exs");
      const r = preCommit(repo.dir);
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });
});

describe("E43: memod verify on an Elixir function", () => {
  const LEDGER = "lib/my_app/ledger.ex";
  const SOURCE = lines(
    "defmodule MyApp.Ledger do",
    '  @doc """',
    "  owns: [[x-books-net-position]]",
    "  verified: ledger-proof",
    '  """',
    "  def balance(deposits, fees) when is_list(deposits) do",
    "    Enum.sum(deposits) - Enum.sum(fees)",
    "  end",
    "",
    "  def balance(deposits, _fees), do: deposits",
    "end",
  );

  it("E43: verify records the tagged function, and an edit of its second clause then gives stale-verification at its first clause", () => {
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

    edit(repo.dir, LEDGER, "_fees), do: deposits", "_fees), do: Enum.sum(deposits)");
    const stale = memod(repo.dir, "lint");
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.deepEqual(findings(stale.stdout).map((f) => [f.rule, f.file, f.line]), [["stale-verification", LEDGER, 6]]);
  });
});

describe("E44: memod view on .ex files", () => {
  interface Candidate {
    components: { id: string; label: string; sublabel?: string }[];
    connections: { from: string; to: string }[];
  }
  const repo = makeRepo({
    "lib/my_app/accounts.ex": lines("defmodule MyApp.Accounts do", "  def find(id), do: id", "end"),
    "lib/my_app/clock.ex": lines("defmodule MyApp.Clock do", "  def now, do: 0", "end"),
    "lib/my_app_web/controllers/user_controller.ex": lines(
      "defmodule MyAppWeb.UserController do",
      "  alias MyApp.Accounts",
      "",
      "  def show(id), do: Jason.encode!(Accounts.find(id))",
      "  def index(id), do: Accounts.find(id)",
      "end",
    ),
  });
  const run = memod(repo.dir, "view", "Phoenix map", "map.json");
  const c = JSON.parse(run.stdout) as Candidate;
  const labelOf = (id: string) => c.components.find((x) => x.id === id)?.label;
  after(() => repo.cleanup());

  it("E44: one connection from the file that uses a module to the file that defines it, whatever the path", () => {
    assert.equal(run.status, 0, run.stderr);
    const edges = c.connections.map((e) => `${labelOf(e.from)} -> ${labelOf(e.to)}`).sort();
    assert.deepEqual(edges, ["user_controller.ex -> Jason", "user_controller.ex -> accounts.ex"]);
  });

  it("E44: a module that no file defines is a package node, and a module a file defines is not", () => {
    assert.deepEqual(c.components.filter((x) => x.sublabel === "package").map((x) => x.label), ["Jason"]);
    assert.deepEqual(c.components.filter((x) => x.sublabel !== "package").map((x) => x.label).sort(), ["accounts.ex", "clock.ex", "user_controller.ex"]);
  });
});
