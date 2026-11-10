import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, find, lines, names, read } from "./elixir-support.ts";

describe("E6: one symbol per function, at its first clause", () => {
  it("E6: later clauses of the same name, of any arity, give no second symbol", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do", // 1
        "  def balance(account), do: 0", // 2
        "  def balance(account, :all), do: 1", // 3
        "  def post(entry), do: entry", // 4
        "  def balance(a, b, c), do: 2", // 5
        "end",
      ),
    );
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.line]), [["balance", 2], ["post", 4]]);
    assert.ok(r.symbols.every((s) => s.file === FILE && s.id === `${FILE}#${s.symbol}`));
  });

  it("E6: the same name in two modules gives one symbol in each", () => {
    const source = lines("defmodule MyApp.Ledger do", "  def run(x), do: x", "  def run(x, y), do: y", "  defmodule Inner do", "    def run(x), do: x", "  end", "end");
    assert.deepEqual(names(source), ["run", "Inner.run"]);
  });
});

describe("E7-E9: which functions are exported", () => {
  const kinds: [string, string, boolean][] = [
    ["def a(x), do: x", "a", true],
    ["defp b(x), do: x", "b", false],
    ["defmacro c(x), do: x", "c", true],
    ["defmacrop d(x), do: x", "d", false],
    ["defguard e(x) when is_integer(x)", "e", true],
    ["defguardp f(x) when is_binary(x)", "f", false],
    ["defdelegate g(x), to: MyApp.Repo", "g", true],
  ];
  for (const [line, name, exported] of kinds)
    it(`E7: ${line} is ${exported ? "exported" : "not exported"}`, () => {
      const s = find(lines("defmodule MyApp.Ledger do", "  import Kernel", `  ${line}`, "end"), name);
      assert.ok(s !== undefined, "symbol exists");
      assert.equal(s.exported, exported);
      assert.equal(s.line, 3);
      assert.notEqual(s.typeOnly, true);
    });

  it("E8: a function under @impl is not exported, and @impl holds for that function only", () => {
    const source = lines(
      "defmodule MyApp.Ledger do", // 1
      "  use GenServer", // 2
      "  @impl true", // 3
      "  def init(arg), do: {:ok, arg}", // 4
      "  def start_link(opts), do: GenServer.start_link(__MODULE__, opts)", // 5
      "  @impl GenServer", // 6
      "  def handle_call(:get, _from, state), do: {:reply, state, state}", // 7
      "  def child_spec(opts), do: %{id: __MODULE__, start: {__MODULE__, :start_link, [opts]}}", // 8
      "end",
    );
    const r = read(source);
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.line, s.exported]), [
      ["init", 4, false],
      ["start_link", 5, true],
      ["handle_call", 7, false],
      ["child_spec", 8, true],
    ]);
  });

  it("E9: a function in a defimpl is not exported", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do",
        "  def total(entries), do: Enum.sum(entries)",
        "end",
        "",
        "defimpl String.Chars, for: MyApp.Invoice do",
        "  def to_string(invoice), do: invoice.number",
        "end",
      ),
    );
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.exported]), [["total", true], ["String.Chars.MyApp.Invoice.to_string", false]]);
  });

  it("E9: a function head in a defprotocol is exported and typeOnly; functions elsewhere are not typeOnly", () => {
    const r = read(
      lines(
        "defprotocol Billable do", // 1
        "  def amount(item)", // 2
        "  def currency(item)", // 3
        "end", // 4
        "", // 5
        "defmodule MyApp.Ledger do", // 6
        "  def total(entries), do: Enum.sum(entries)", // 7
        "end",
      ),
    );
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.line, s.exported, s.typeOnly === true]), [
      ["amount", 2, true, true],
      ["currency", 3, true, true],
      ["MyApp.Ledger.total", 7, true, false],
    ]);
  });
});

describe("E10: symbol names", () => {
  it("E10: the first module gives bare names; nested, second and impl modules give the module name in front", () => {
    const source = lines(
      "defmodule MyApp.Accounts do", // 1
      "  def register(attrs), do: attrs", // 2
      "  def valid?(attrs), do: true", // 3
      "  def save!(attrs), do: attrs", // 4
      "", // 5
      "  defmodule Inner do", // 6
      "    def run(x), do: x", // 7
      "  end", // 8
      "", // 9
      "  def after_inner(x), do: x", // 10
      "end", // 11
      "", // 12
      "defmodule Other.Mod do", // 13
      "  def run(x), do: x", // 14
      "end", // 15
      "", // 16
      "defimpl String.Chars, for: User do", // 17
      "  def to_string(user), do: user.name", // 18
      "end",
    );
    assert.deepEqual(read(source).symbols.map((s) => [s.symbol, s.line]), [
      ["register", 2],
      ["valid?", 3],
      ["save!", 4],
      ["Inner.run", 7],
      ["after_inner", 10],
      ["Other.Mod.run", 14],
      ["String.Chars.User.to_string", 18],
    ]);
  });
});

describe("E11: only lines directly in a module body count", () => {
  it("E11: a def in quote, a function body, an fn, a string, a heredoc, a sigil or a comment gives no symbol, also with wrong indentation", () => {
    const source = lines(
      "def outside_before(x), do: x",
      "",
      "defmodule MyApp.Web do",
      "  defmacro __using__(_opts) do",
      "    quote do",
      "      def injected(x), do: x",
      "def unindented(x), do: x",
      "    end",
      "  end",
      "",
      "  def run(items) do",
      "    def nested_in_body(x), do: x",
      "    Enum.map(items, fn item ->",
      "  def in_fn(x), do: x",
      "      item",
      "    end)",
      "  end",
      "",
      '  @banner """',
      "  def in_heredoc(x), do: x",
      '  """',
      "",
      '  @pattern ~S"""',
      "def in_sigil(x), do: x",
      '"""',
      "",
      "  # def in_comment(x), do: x",
      '  def label, do: "def in_string(x), do: x"',
      "  defp helper(x), do: x",
      "end",
      "",
      "def outside_after(x), do: x",
    );
    assert.deepEqual(names(source), ["__using__", "run", "label", "helper"]);
  });
});

describe("E12: definitions that give no symbol", () => {
  it("E12: unquote names, operators, defstruct, defexception, @type, @callback and defoverridable give no symbol", () => {
    const source = lines(
      "defmodule MyApp.Ledger do", // 1
      "  defstruct [:id, :amount]", // 2
      "  defexception [:message]", // 3
      "", // 4
      "  @type t :: %__MODULE__{id: integer(), amount: integer()}", // 5
      "  @callback charge(integer()) :: :ok", // 6
      "  defoverridable charge: 1", // 7
      "", // 8
      "  for name <- [:debit, :credit] do", // 9
      "    def unquote(name)(entry), do: entry", // 10
      "    defp unquote(:secret)(entry), do: entry", // 11
      "  end", // 12
      "", // 13
      "  def a + b, do: Decimal.add(a, b)", // 14
      "  def a == b, do: Decimal.eq?(a, b)", // 15
      "  def real(x), do: x", // 16
      "end",
    );
    assert.deepEqual(read(source).symbols.map((s) => [s.symbol, s.line]), [["real", 16]]);
  });
});

describe("E13: every clause form gives its symbol", () => {
  it("E13: do/end, do: on one line, do: on the next line, a head with no body, a guard and no parentheses", () => {
    const source = lines(
      "defmodule MyApp.Ledger do", // 1
      "  def f(x) do", // 2
      "    x", // 3
      "  end", // 4
      "  def g(x), do: x", // 5
      "  def h(x),", // 6
      "    do: x", // 7
      "  def i(x \\\\ 1)", // 8
      "  def j(x) when is_integer(x) do", // 9
      "    x", // 10
      "  end", // 11
      "  def version do", // 12
      '    "1.0"', // 13
      "  end", // 14
      "  defp k, do: :ok", // 15
      "end",
    );
    assert.deepEqual(read(source).symbols.map((s) => [s.symbol, s.line, s.exported]), [
      ["f", 2, true],
      ["g", 5, true],
      ["h", 6, true],
      ["i", 8, true],
      ["j", 9, true],
      ["version", 12, true],
      ["k", 15, false],
    ]);
  });
});
