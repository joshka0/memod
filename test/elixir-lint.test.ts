import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { BROKEN, lines, lintFiles, read } from "./elixir-lint-support.ts";
import { findings, makeRepo, memod, write } from "./support.ts";

/** A module whose only function is untagged and whose `@doc` holds a malformed tag. */
const badTag = (name: string) => lines(`defmodule ${name} do`, '  @doc """', "  owns: nope", '  """', "  def run, do: :ok", "end");
const owner = (name: string, fun: string, topic: string) =>
  lines(`defmodule ${name} do`, '  @doc """', `  owns: [[${topic}]]`, '  """', `  def ${fun}, do: :ok`, "end");

describe("E37, E40, E41: memod lint on a repo with .ex files", () => {
  const repo = makeRepo({
    "lib/my_app/tracked.ex": BROKEN.replace("MyApp.Broken", "MyApp.Tracked"),
    "mix.exs": badTag("MyApp.MixProject"),
    "test/my_app_test.exs": badTag("MyAppTest"),
  });
  // Written after the commit, so these files are untracked and count as changed.
  write(repo.dir, {
    "lib/deep/untracked.ex": lines("defmodule MyApp.Deep do", '  @doc """', "  Prose.", "  boundary: maybe", '  """', "  def g, do: :ok", "end"),
    "config/config.exs": badTag("MyApp.Config"),
    "priv/repo/seeds.exs": badTag("MyApp.Seeds"),
    "lib/helper.ex": lines("defmodule MyApp.Helper do", "  def helper, do: :ok", "end"),
    "test/support/data_case.ex": lines("defmodule MyApp.DataCase do", "  def helper, do: :ok", "end"),
    "apps/web/test/support/conn_case.ex": lines("defmodule MyAppWeb.ConnCase do", "  def build_conn, do: :ok", "end"),
    "lib/bad/missing_end.ex": "defmodule MyApp.A do\n  def f do\n    :ok\n",
    "lib/bad/extra_end.ex": "defmodule MyApp.B do\n  def f, do: 1\nend\nend\nend\n",
    "lib/bad/string.ex": 'defmodule MyApp.C do\n  def f, do: "abc\n  def g, do: 1\nend\n',
    "lib/bad/heredoc.ex": 'defmodule MyApp.D do\n  @doc """\n  never closed\n  def f, do: 1\nend\n',
    "lib/bad/sigil.ex": "defmodule MyApp.E do\n  def f, do: ~s(abc\nend\n",
    "lib/bad/empty.ex": "",
    "lib/bad/comments.ex": "# nothing here\n# but comments\n",
  });
  const run = memod(repo.dir, "lint");
  const all = findings(run.stdout);
  const of = (file: string) => all.filter((f) => f.file === file).map((f) => [f.rule, f.line]);
  after(() => repo.cleanup());

  it("E37: tracked and untracked .ex files are indexed, and a finding prints as file:line  rule  message", () => {
    assert.equal(run.status, 1, run.stderr);
    assert.deepEqual(of("lib/my_app/tracked.ex"), [["malformed-tag", 3]]);
    assert.deepEqual(of("lib/deep/untracked.ex"), [["malformed-tag", 4], ["untagged-export", 6]]);
    assert.match(run.stdout, /^lib\/deep\/untracked\.ex:4 {2}malformed-tag {2}\S/m);
  });

  it("E37: .exs files (mix.exs, tests, config, scripts) are not read", () => {
    assert.deepEqual(all.filter((f) => f.file.endsWith(".exs")), []);
  });

  it("E40: an untagged def in a file under test/ gives no finding, and the same file under lib/ does", () => {
    assert.deepEqual(of("test/support/data_case.ex"), []);
    assert.deepEqual(of("apps/web/test/support/conn_case.ex"), []);
    assert.deepEqual(of("lib/helper.ex"), [["untagged-export", 2]]);
  });

  it("E41: bad Elixir files do not make lint print on stderr, and real findings still count", () => {
    assert.equal(run.stderr, "");
    assert.deepEqual(of("lib/my_app/tracked.ex"), [["malformed-tag", 3]]);
  });
});

describe("E38: two .ex files that own one topic", () => {
  const issuer = owner("MyApp.Sessions.Issuer", "issue", "x-session-token");
  const cache = owner("MyApp.Sessions.Cache", "rotate", "x-session-token");
  const dups = (files: Record<string, string>) => lintFiles(files).filter((f) => f.rule === "duplicate-owner");

  it("E38: give duplicate-owner on both when neither uses the other's module", () => {
    const f = dups({ "lib/sessions/issuer.ex": issuer, "lib/sessions/cache.ex": cache });
    assert.deepEqual(f.map((x) => [x.file, x.topic]).sort(), [["lib/sessions/cache.ex", "x-session-token"], ["lib/sessions/issuer.ex", "x-session-token"]]);
  });

  it("E38: give none when one uses the other's module, in either direction and through an alias", () => {
    const uses = (call: string, head = "") =>
      lines("defmodule MyApp.Sessions.Issuer do", head, '  @doc """', "  owns: [[x-session-token]]", '  """', `  def issue, do: ${call}`, "end");
    assert.deepEqual(dups({ "lib/sessions/issuer.ex": uses("MyApp.Sessions.Cache.get()"), "lib/sessions/cache.ex": cache }), []);
    assert.deepEqual(dups({ "lib/sessions/issuer.ex": issuer, "lib/sessions/cache.ex": cache.replace("def rotate, do: :ok", "def rotate, do: MyApp.Sessions.Issuer.issue()") }), []);
    assert.deepEqual(dups({ "lib/sessions/issuer.ex": uses("Cache.get()", "  alias MyApp.Sessions.Cache"), "lib/sessions/cache.ex": cache }), []);
  });

  it("E38: owners of different topics give none", () => {
    assert.deepEqual(dups({ "lib/sessions/issuer.ex": issuer, "lib/sessions/cache.ex": owner("MyApp.Sessions.Cache", "rotate", "x-session-cache") }), []);
  });
});

describe("E39: untagged-export in a changed .ex file", () => {
  const source = lines(
    "defmodule MyApp.Cache do",
    "  def get(key), do: key",
    "  defp hidden(key), do: key",
    "  @impl true",
    "  def init(arg), do: {:ok, arg}",
    '  @doc """',
    "  owns: [[x-cache-eviction-policy]]",
    '  """',
    "  def evict(key), do: key",
    "end",
    "",
    "defimpl String.Chars, for: MyApp.Cache do",
    '  def to_string(_cache), do: "cache"',
    "end",
    "",
    "defprotocol MyApp.Sink do",
    "  def write(sink, data)",
    "end",
  );
  const untagged = (changed?: string[]) => lintFiles({ "lib/my_app/cache.ex": source }, changed).filter((f) => f.rule === "untagged-export");

  it("E39: an untagged def is reported at its line; a tagged def, a defp, an @impl function, a defimpl function and a defprotocol head are not", () => {
    assert.deepEqual(untagged().map((f) => [f.line, f.symbol]), [[2, "get"]]);
  });

  it("E39: no finding when the file is not changed", () => {
    assert.deepEqual(untagged([]), []);
  });
});

describe("E41: the reader never throws on bad input", () => {
  const inputs: [string, string][] = [
    ["a missing end", "defmodule MyApp.A do\n  def f do\n    :ok\n"],
    ["one end too many", "defmodule MyApp.B do\n  def f, do: 1\nend\nend\nend\n"],
    ["an unterminated string", 'defmodule MyApp.C do\n  def f, do: "abc\n  def g, do: 1\nend\n'],
    ["an unterminated heredoc", 'defmodule MyApp.D do\n  @doc """\n  owns: [[x-a-b]]\n  def f, do: 1\nend\n'],
    ["an unterminated sigil", "defmodule MyApp.E do\n  def f, do: ~s(abc\nend\n"],
    ["an unterminated heredoc sigil", 'defmodule MyApp.F do\n  def f, do: ~S"""\n  abc\nend\n'],
    ["an interpolation that never closes", 'defmodule MyApp.G do\n  def f(x), do: "a #{x\nend\n'],
    ["a head cut off at the end", "defmodule MyApp.H do\n  def f("],
    ["a lone quote and a lone sigil", '"\n~'],
    ["a module keyword and nothing else", "defmodule"],
  ];
  for (const [name, source] of inputs)
    it(`E41: ${name}`, () => {
      const r = read(source);
      assert.equal(r.file.file, "lib/my_app/report.ex");
      assert.ok(Array.isArray(r.symbols) && Array.isArray(r.problems) && Array.isArray(r.file.imports));
    });

  it("E41: an empty file and a file of only comments give no symbol, no import, no problem and no header", () => {
    for (const source of ["", "\n\n", "# one\n# two\n"]) {
      const r = read(source);
      assert.deepEqual([r.symbols, r.problems, r.file.imports, r.file.header], [[], [], [], undefined], JSON.stringify(source));
    }
  });
});
