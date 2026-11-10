import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, find, lines, OWNS, read, tagsOf } from "./elixir-support.ts";

const mod = (...body: string[]) => lines("defmodule MyApp.Ledger do", ...body, "end");
const HEREDOC = ['  @doc """', "  Net position of an account.", "", "  owns: [[x-ledger-balance]]", '  """'];

describe("E18: the @doc before a function gives its tags", () => {
  const forms: [string, string[]][] = [
    ["a heredoc", HEREDOC],
    ["a one-line string", ['  @doc "owns: [[x-ledger-balance]]"']],
    ["a ~S heredoc sigil", ['  @doc ~S"""', "  owns: [[x-ledger-balance]]", '  """']],
    ["a ~s one-line sigil", ["  @doc ~s(owns: [[x-ledger-balance]])"]],
    ["a heredoc, then a one-line @spec", [...HEREDOC, "  @spec balance(map()) :: integer()"]],
    ["a heredoc, then a @spec over several lines", [...HEREDOC, "  @spec balance(", "          account :: map(),", "          opts :: keyword()", "        ) :: integer()"]],
    ["a heredoc, then @impl true", [...HEREDOC, "  @impl true"]],
    ["a heredoc, then @deprecated", [...HEREDOC, '  @deprecated "use net/1"']],
    ["a heredoc, then @doc since:", [...HEREDOC, '  @doc since: "1.2"']],
    ["a heredoc, then blank lines", [...HEREDOC, "", ""]],
    ["a heredoc, then @spec and a blank line", [...HEREDOC, "  @spec balance(map()) :: integer()", ""]],
  ];
  for (const [name, doc] of forms)
    it(`E18: ${name} keeps its tags on the function`, () => {
      const source = mod("  def other(x), do: x", "", ...doc, "  def balance(account), do: 0");
      assert.deepEqual(tagsOf(source, "balance"), OWNS);
      assert.deepEqual(tagsOf(source, "other"), []);
      assert.equal(find(source, "balance")?.line, source.split("\n").findIndex((l) => l.includes("def balance")) + 1);
      assert.deepEqual(read(source).problems, []);
    });

  it("E18: every tag kind of the heredoc is read, in source order", () => {
    const source = mod('  @doc """', "  owns: [[x-ledger-balance]]", "  post: returns cents", '  """', "  def balance(account), do: 0");
    assert.deepEqual(tagsOf(source, "balance"), [...OWNS, { kind: "post", text: "returns cents" }]);
  });
});

describe("E19: a @doc is used once, by the next function of its module", () => {
  it("E19: the function after the documented one has no tags from it", () => {
    const source = mod(...HEREDOC, "  def balance(account), do: 0", "  def post(entry), do: entry");
    assert.deepEqual(tagsOf(source, "balance"), OWNS);
    assert.deepEqual(tagsOf(source, "post"), []);
  });

  it("E19: a @doc before a nested module tags the next function of its own module, not the function inside the nested one", () => {
    const source = mod('  @doc "owns: [[x-ledger-balance]]"', "  defmodule Inner do", "    def run(x), do: x", "  end", "  def after_inner(x), do: x", "  def last(x), do: x");
    assert.deepEqual(tagsOf(source, "Inner.run"), []);
    assert.deepEqual(tagsOf(source, "after_inner"), OWNS);
    assert.deepEqual(tagsOf(source, "last"), []);
  });

  it("E19: a @doc at the end of a module does not tag the first function of the next module", () => {
    const source = lines("defmodule MyApp.Ledger do", "  def a, do: 1", '  @doc "owns: [[x-ledger-balance]]"', "end", "", "defmodule MyApp.Other do", "  def b, do: 2", "end");
    assert.deepEqual(tagsOf(source, "MyApp.Other.b"), []);
    assert.deepEqual(tagsOf(source, "a"), []);
  });

  it("E19: a @doc on a later clause of a known function is ignored and does not leak to the next function", () => {
    const source = mod("  def balance(account), do: 0", '  @doc "owns: [[x-ledger-balance]]"', "  def balance(account, :all), do: 1", "  def other(x), do: x");
    assert.deepEqual(tagsOf(source, "balance"), []);
    assert.deepEqual(tagsOf(source, "other"), []);
  });
});

describe("E20: docs that are not function docs", () => {
  it("E20: @doc false gives no tags and no finding", () => {
    const source = mod("  @doc false", "  def internal(x), do: x");
    assert.deepEqual(tagsOf(source, "internal"), []);
    assert.deepEqual(read(source).problems, []);
  });

  it("E20: a @typedoc before a @type and a function gives that function no tags", () => {
    const source = mod('  @typedoc "owns: [[x-ledger-balance]]"', "  @type t :: map()", "  def balance(account), do: 0");
    assert.deepEqual(tagsOf(source, "balance"), []);
  });

  it("E20: a @moduledoc right above the first function gives that function no tags", () => {
    const source = mod('  @moduledoc """', "  module: [[x-ledger]]", "  owns: [[x-ledger-balance]]", '  """', "  def balance(account), do: 0");
    assert.deepEqual(tagsOf(source, "balance"), []);
  });
});

describe("E21: tags from # comment lines", () => {
  it("E21: the comment run above a defp tags it, and the defp stays not exported", () => {
    const source = mod("  # Computes the balance.", "  # owns: [[x-ledger-balance]]", "  # post: returns cents", "  defp balance(account), do: 0");
    assert.deepEqual(tagsOf(source, "balance"), [...OWNS, { kind: "post", text: "returns cents" }]);
    assert.equal(find(source, "balance")?.exported, false);
  });

  it("E21: the comment run above the attribute lines above a def tags it", () => {
    const source = mod("  # owns: [[x-ledger-balance]]", "  @spec balance(map()) :: integer()", '  @deprecated "use net/1"', "  def balance(account), do: 0");
    assert.deepEqual(tagsOf(source, "balance"), OWNS);
  });

  const detached: [string, string[]][] = [
    ["a blank line", ["  # owns: [[x-ledger-balance]]", "", "  def balance(account), do: 0"]],
    ["a code line that is not an attribute", ["  # owns: [[x-ledger-balance]]", "  alias MyApp.Repo", "  def balance(account), do: 0"]],
    ["a blank line before an attribute", ["  # owns: [[x-ledger-balance]]", "", "  @spec balance(map()) :: integer()", "  def balance(account), do: 0"]],
    ["a blank line after an attribute", ["  # owns: [[x-ledger-balance]]", "  @spec balance(map()) :: integer()", "", "  def balance(account), do: 0"]],
    ["a code line between the comment run and an attribute", ["  # owns: [[x-ledger-balance]]", "  import Enum", "  @spec balance(map()) :: integer()", "  def balance(account), do: 0"]],
  ];
  for (const [name, body] of detached)
    it(`E21: ${name} detaches the comment run`, () => {
      assert.deepEqual(tagsOf(mod(...body), "balance"), []);
    });

  it("E21: when a @doc exists, the @doc wins over the comment run", () => {
    const source = mod("  # owns: [[x-ledger-comment]]", '  @doc "owns: [[x-ledger-balance]]"', "  def balance(account), do: 0");
    assert.deepEqual(tagsOf(source, "balance"), OWNS);
  });

  it("E21: a comment run tags only the function right below it", () => {
    const source = mod("  # owns: [[x-ledger-balance]]", "  defp balance(account), do: 0", "  defp other(x), do: x");
    assert.deepEqual(tagsOf(source, "balance"), OWNS);
    assert.deepEqual(tagsOf(source, "other"), []);
  });
});

describe("E22: a malformed tag gives one malformed-tag finding at its file line", () => {
  it("E22: in a heredoc @doc", () => {
    const source = mod(
      "  use GenServer", // 2
      '  @doc """', // 3
      "  Books.", // 4
      "  boundary: maybe", // 5
      '  """', // 6
      "  def a(x), do: x",
    );
    assert.deepEqual(read(source).problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 5]]);
  });

  it("E22: in a one-line @doc", () => {
    const source = mod("  def a(x), do: x", "", '  @doc "owns: not-a-topic"', "  def b(x), do: x");
    assert.deepEqual(read(source).problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 4]]);
  });

  it("E22: in a # comment above a defp", () => {
    const source = mod("  def a(x), do: x", "", "  # Computes b.", "  # owns: not-a-topic", "  defp b(x), do: x");
    assert.deepEqual(read(source).problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 5]]);
  });

  it("E22: prose lines and unknown keys give no finding", () => {
    const source = mod('  @doc """', "  Builds a balance. Note: this is prose.", "  See also: the manual", "  owns: [[x-ledger-balance]]", '  """', "  def balance(account), do: 0");
    assert.deepEqual(read(source).problems, []);
    assert.deepEqual(tagsOf(source, "balance"), OWNS);
  });
});

describe("E23: a tag line is read with its indentation removed", () => {
  it("E23: a heredoc indented eight spaces, and one indented with a tab", () => {
    const deep = mod('        @doc """', "        owns: [[x-ledger-balance]]", '        """', "        def balance(account), do: 0");
    const tabbed = mod('\t@doc """', "\towns: [[x-ledger-balance]]", '\t"""', "\tdef balance(account), do: 0");
    assert.deepEqual(tagsOf(deep, "balance"), OWNS);
    assert.deepEqual(tagsOf(tabbed, "balance"), OWNS);
  });

  it("E23: a heredoc in a nested module", () => {
    const source = mod("  defmodule Inner do", '    @doc """', "    owns: [[x-ledger-balance]]", '    """', "    def run(x), do: x", "  end");
    assert.deepEqual(tagsOf(source, "Inner.run"), OWNS);
  });

  it("E23: a malformed tag in a nested module's heredoc is reported at its file line", () => {
    const source = mod(
      "  defmodule Inner do", // 2
      '    @doc """', // 3
      "    Runs.", // 4
      "    boundary: maybe", // 5
      '    """', // 6
      "    def run(x), do: x", // 7
      "  end",
    );
    assert.deepEqual(read(source).problems.map((p) => [p.rule, p.line]), [["malformed-tag", 5]]);
  });
});
