import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashOf, lines, read, swap } from "./elixir-support.ts";

const DOC = ['  @doc """', "  owns: [[x-ledger-net-position]]", "  verified: ledger-proof", '  """'];
const indent = (text: string) => text.split("\n").map((l) => (l === "" ? l : `  ${l}`)).join("\n");
const AFTER = "\n  def audit, do: 1\n";

/** A module with the tagged `decl` (written unindented). `before`, `between` and `after` are whole indented lines. */
const mod = (decl: string, o: { doc?: string[]; before?: string; between?: string; after?: string } = {}) =>
  `defmodule MyApp.Ledger do\n${o.before ?? ""}${lines(...(o.doc ?? DOC))}${o.between ?? ""}${indent(decl)}\n${o.after ?? ""}end\n`;

const FUNC = ["def balance(deposits, fees) do", "  gross = Enum.sum(deposits)", "  gross - Enum.sum(fees)", "end"].join("\n");
const hash = (decl: string, o = {}) => hashOf(mod(decl, o), decl.match(/def\w* (\w+)/)![1]!);

describe("E24: only a verified: function carries codeHash", () => {
  it("E24: a verified: function has a 16-digit hex codeHash; an owns-only function and an untagged one have none", () => {
    const source = `${mod(FUNC, { after: `\n  @doc "owns: [[x-ledger-audit]]"\n  def audit, do: 1\n\n  def bare, do: 2\n` })}`;
    assert.match(hashOf(source, "balance")!, /^[0-9a-f]{16}$/);
    const r = read(source);
    for (const name of ["audit", "bare"]) assert.equal("codeHash" in r.symbols.find((s) => s.symbol === name)!, false, name);
  });

  it("E24: the hash follows the code, not the name: two bodies give two hashes", () => {
    assert.notEqual(hash("def a, do: 1"), hash("def b, do: 2"));
  });

  it("E24: a defp tagged by # comments with verified: carries a codeHash", () => {
    const source = lines("defmodule MyApp.Ledger do", "  # owns: [[x-ledger-net-position]]", "  # verified: ledger-proof", "  defp balance(x), do: x", "end");
    assert.match(hashOf(source, "balance")!, /^[0-9a-f]{16}$/);
  });
});

describe("E25: the hash ignores everything outside the function", () => {
  const base = hash(FUNC, { after: AFTER });
  const unchanged: [string, string][] = [
    ["a doc line is added", mod(FUNC, { doc: [...DOC.slice(0, 3), "  post: returns cents", DOC[3]!], after: AFTER })],
    ["the owns topic is reworded", mod(FUNC, { doc: DOC.map((l) => l.replace("x-ledger-net-position", "x-ledger-total")), after: AFTER })],
    ["a @spec is added", mod(FUNC, { between: "  @spec balance([integer()], [integer()]) :: integer()\n", after: AFTER })],
    ["a @spec over several lines is added", mod(FUNC, { between: "  @spec balance(\n          deposits :: [integer()],\n          fees :: [integer()]\n        ) :: integer()\n", after: AFTER })],
    ["a comment is added above it", mod(FUNC, { between: "  # reworded note\n", after: AFTER })],
    ["another function is added above it", mod(FUNC, { before: "  def audit0, do: 0\n\n", after: AFTER })],
    ["another function below it changes", mod(FUNC, { after: AFTER.replace("do: 1", "do: 2") })],
  ];
  for (const [name, source] of unchanged)
    it(`E25: the hash stays the same when ${name}`, () => {
      assert.equal(hashOf(source, "balance"), base);
    });

  it("E25: a comment change on a comment-tagged defp keeps the hash", () => {
    const src = (c: string) => lines("defmodule MyApp.Ledger do", "  # owns: [[x-ledger-net-position]]", c, "  # verified: ledger-proof", "  defp balance(x), do: x + 1", "end");
    assert.equal(hashOf(src("  # post: returns cents"), "balance"), hashOf(src("  # post: returns whole cents"), "balance"));
  });
});

describe("E26: one character changed inside the function changes the hash", () => {
  const changed: [string, string][] = [
    ["in the head", swap(FUNC, "balance(deposits, fees)", "balance(deposits, fee)")],
    ["in the body", swap(FUNC, "gross = Enum", "gros = Enum")],
    ["on the last line of the body", swap(FUNC, "gross - Enum", "gross + Enum")],
    ["on the last character of the last body line", swap(FUNC, "(fees)\nend", "(feez)\nend")],
  ];
  for (const [name, decl] of changed)
    it(`E26: ${name}`, () => {
      assert.notEqual(hash(decl), hash(FUNC));
    });

  it("E26: the one-line body of a do: function", () => {
    assert.notEqual(hash("def one, do: 1"), hash("def one, do: 2"));
  });
});

describe("E27: the hash covers every clause of the function in its module", () => {
  const clauses = ["def classify(n) when n < 0, do: :negative", "def classify(0), do: :zero", "def classify(n), do: :positive"];
  const multi = (c: string[], between = "") => `defmodule MyApp.Ledger do\n${lines(...DOC)}  ${c[0]}\n  ${c[1]}\n${between}${c.slice(2).map((x) => `  ${x}\n`).join("")}end\n`;
  const OTHER = "  def other(x), do: x\n\n";
  const base = hashOf(multi(clauses, OTHER), "classify");

  it("E27: all clauses give one hashed symbol", () => {
    assert.match(base!, /^[0-9a-f]{16}$/);
    assert.deepEqual(read(multi(clauses, OTHER)).symbols.map((s) => s.symbol), ["classify", "other"]);
  });

  it("E27: a change in the second clause changes the hash", () => {
    assert.notEqual(hashOf(multi([clauses[0]!, clauses[1]!.replace(":zero", ":nil"), clauses[2]!], OTHER), "classify"), base);
  });

  it("E27: a change in the last clause changes the hash, also when another function stands between the clauses", () => {
    assert.notEqual(hashOf(multi([clauses[0]!, clauses[1]!, clauses[2]!.replace(":positive", ":plus")], OTHER), "classify"), base);
  });

  it("E27: a change in the function between the clauses does not change the hash", () => {
    assert.equal(hashOf(multi(clauses, OTHER.replace("x)", "x + 1)")), "classify"), base);
  });

  it("E27: a new clause changes the hash", () => {
    assert.notEqual(hashOf(multi([...clauses, "def classify(n) when n > 100, do: :large"], OTHER), "classify"), base);
  });

  it("E27: a new clause of another arity, after the function in between, changes the hash", () => {
    assert.notEqual(hashOf(multi([...clauses, "def classify(n, :strict) when n > 0, do: :positive"], OTHER), "classify"), base);
  });
});

describe("E28: the hash reaches the real end of the function", () => {
  /** [name, declaration, [from, to] inside it]. */
  const covered: [string, string, [string, string]][] = [
    ["a do: body on the same line", "def rate(amount), do: amount * 2", ["* 2", "* 3"]],
    ["a do: on the next line", "def rate(amount),\n  do: amount * 2", ["* 2", "* 3"]],
    ["a body after a trailing +", "def total(gross, fees, levy), do: gross +\n    fees +\n    levy", ["    levy", "    lev"]],
    ["a body after a trailing |>", "def clean(text), do: text |>\n    String.trim() |>\n    String.downcase()", ["downcase", "upcase"]],
    ["a body after a trailing <>", 'def label(first, last), do: first <>\n    " " <>\n    last', ["    last", "    lost"]],
    ["a body after a trailing comma", "def tag(meta), do: Map.put meta,\n    :tag,\n    :ledger", [":ledger", ":ledgers"]],
    ["a body whose next lines start with |>", "def clean(text), do: text\n    |> String.trim()\n    |> String.downcase()", ["downcase", "upcase"]],
    ["a head with a multi-line parameter list", "def configure(\n      name,\n      retries\n    ) do\n  retries\nend", ["retries\n    ) do", "retriez\n    ) do"]],
    ["a body with a heredoc that holds a blank line", 'def banner(name) do\n  """\n  Hello #{name}\n\n  Goodbye\n  """\nend', ["Goodbye", "Goodbyes"]],
    ["a do: body that is a heredoc with a blank line", 'def banner(name), do: """\n  Hello #{name}\n\n  Goodbye\n  """', ["Goodbye", "Goodbyes"]],
  ];
  for (const [name, decl, [from, to]] of covered)
    it(`E28: the hash covers ${name}`, () => {
      const base = hash(decl, { after: AFTER });
      assert.match(base!, /^[0-9a-f]{16}$/);
      assert.notEqual(hash(swap(decl, from, to), { after: AFTER }), base, "a change inside the function");
      assert.equal(hash(decl, { after: AFTER.replace("do: 1", "do: 2") }), base, "a change after the function");
    });
});

describe("E29: known limit", () => {
  it("E29: a do: body that continues on the next line with no trailing operator, no leading operator and no open bracket is hashed only to the end of its first line", () => {
    const decl = "def roles(base), do:\n    Enum.uniq(base)";
    const base = hash(decl, { after: AFTER });
    assert.equal(hash(swap(decl, "uniq", "reverse"), { after: AFTER }), base, "the continuation line is outside the hash");
    assert.notEqual(hash(swap(decl, "roles(base)", "roles(bass)"), { after: AFTER }), base, "the first line is inside the hash");
  });
});
