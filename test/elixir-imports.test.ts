import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { elixirImportTargets, importLinked } from "../src/imports.pure.ts";
import { importsOf, indexOf, lines, lintFiles, modulesOf, wrap } from "./elixir-lint-support.ts";

describe("E30: each module name the code uses is one import, at its first line", () => {
  const cases: [string, string[], [string, number][]][] = [
    ["alias", ["alias Billing.Ledger"], [["Billing.Ledger", 2]]],
    ["import with options", ["import Ecto.Query, only: [from: 2]"], [["Ecto.Query", 2]]],
    ["require", ["require Logger"], [["Logger", 2]]],
    ["use with options", ["use GenServer, restart: :transient"], [["GenServer", 2]]],
    ["a call drops the function name", ["def rate(x), do: MyApp.Billing.Tax.rate(x)"], [["MyApp.Billing.Tax", 2]]],
    ["a struct literal", ["def build(n), do: %MyApp.Accounts.User{name: n}"], [["MyApp.Accounts.User", 2]]],
    ["a struct in a function head", ["def show(%Decimal{} = d), do: d"], [["Decimal", 2]]],
    ["types in a spec", ["@spec parse(String.t()) :: Date.t()"], [["Date", 2], ["String", 2]]],
    ["a capture", ["def labels(xs), do: Enum.map(xs, &Decimal.to_string/1)"], [["Decimal", 2], ["Enum", 2]]],
  ];
  for (const [name, body, expected] of cases)
    it(`E30: ${name}`, () => {
      assert.deepEqual(importsOf(wrap(...body)), expected);
    });

  it("E30: a name used twice is one import, at its first line", () => {
    const source = wrap("def a(x), do: Jason.encode!(x)", "def b(x), do: Jason.decode!(x)", "def c(x), do: Enum.count(x)", "def d(x), do: Jason.encode!(x)");
    assert.deepEqual(importsOf(source), [["Jason", 2], ["Enum", 4]]);
  });

  it("E30: an alias line and a later use of the full name are one import, at the alias line", () => {
    const source = wrap("alias Billing.Ledger", "def a(x), do: Billing.Ledger.post(x)");
    assert.deepEqual(importsOf(source), [["Billing.Ledger", 2]]);
  });
});

describe("E31: an alias expands", () => {
  const source = lines(
    "defmodule MyAppWeb.UserController do",
    "  alias MyApp.Accounts.User",
    "  alias MyApp.Billing.Invoice, as: Bill",
    "  alias MyApp.Reports.{Daily, Weekly.Summary}",
    "",
    "  def show(id) do",
    "    User.new(id)",
    "    User.Admin.build(id)",
    "    Bill.total(id)",
    "    Daily.run()",
    "    Summary.run()",
    "  end",
    "end",
  );

  it("E31: a short name takes its full name, and a name under it extends that", () => {
    assert.deepEqual(importsOf(source), [
      ["MyApp.Accounts.User", 2],
      ["MyApp.Billing.Invoice", 3],
      ["MyApp.Reports.Daily", 4],
      ["MyApp.Reports.Weekly.Summary", 4],
      ["MyApp.Accounts.User.Admin", 8],
    ]);
  });

  it("E31: alias ... as:, the new name expands, and a name under it extends the full module", () => {
    const one = wrap("alias MyApp.Billing.Invoice, as: Bill", "def a(x), do: Bill.total(x)", "def b(x), do: Bill.Line.new(x)");
    assert.deepEqual(importsOf(one), [["MyApp.Billing.Invoice", 2], ["MyApp.Billing.Invoice.Line", 4]]);
  });
});

describe("E32: the file's own modules are not imports", () => {
  it("E32: the defmodule name, __MODULE__ and a nested module's short name give no import", () => {
    const source = lines(
      "defmodule MyApp.Shop.Cart do",
      "  defmodule Line do",
      "    defstruct [:sku, :qty]",
      "  end",
      "",
      "  def add(cart, sku) do",
      "    line = %Line{sku: sku, qty: 1}",
      "    %__MODULE__{cart | lines: [line | cart.lines]}",
      "    __MODULE__.total(cart)",
      "    Jason.encode!(line)",
      "  end",
      "end",
    );
    assert.deepEqual(importsOf(source), [["Jason", 10]]);
  });
});

describe("E33: names in text and atoms are not imports", () => {
  it("E33: strings, heredocs, sigils, comments, docs, charlists and atoms give no import; real code after them does", () => {
    const source = lines(
      "defmodule MyApp.Mailer do",
      '  @moduledoc """',
      "  Sends mail through Swoosh.Mailer and Bamboo.Email.",
      '  """',
      "  # Calls Req.get/1 for the API.",
      '  @doc "Wraps Tesla.Client"',
      "  def send(to) do",
      '    msg = "Plug.Conn is not used here: Phoenix.Router"',
      "    raw = ~S(Ecto.Changeset.cast())",
      "    re = ~r/Regex.Match/i",
      "    words = ~w(Kernel.Special Process.Alias)",
      "    legacy = 'IO.Charlist'",
      "    note = \"\"\"",
      "    Gettext.Backend",
      '    """',
      "    :erlang.system_time()",
      "    :crypto.hash(:sha256, to)",
      "    {:ok, :done}",
      '    Logger.info("sent")',
      "  end",
      "end",
    );
    assert.deepEqual(importsOf(source), [["Logger", 19]]);
  });
});

describe("E34: the record lists the modules the file defines", () => {
  it("E34: defmodule and defprotocol give their full name, a nested one with its parent in front, and a defimpl none", () => {
    const source = lines(
      "defmodule MyApp.Shop do",
      "  defmodule Cart do",
      "    defmodule Line do",
      "      defstruct [:sku]",
      "    end",
      "  end",
      "",
      "  defmodule Billing.Tax do",
      "    def rate, do: 0.2",
      "  end",
      "",
      "  defprotocol Priced do",
      "    def price(item)",
      "  end",
      "end",
      "",
      "defmodule MyApp.Shop.Report do",
      "  def run, do: :ok",
      "end",
      "",
      "defimpl String.Chars, for: MyApp.Shop.Cart do",
      "  def to_string(_cart), do: \"cart\"",
      "end",
      "",
      "defimpl MyApp.Shop.Priced, for: Integer do",
      "  def price(n), do: n",
      "end",
    );
    assert.deepEqual(modulesOf(source), [
      "MyApp.Shop",
      "MyApp.Shop.Billing.Tax",
      "MyApp.Shop.Cart",
      "MyApp.Shop.Cart.Line",
      "MyApp.Shop.Priced",
      "MyApp.Shop.Report",
    ]);
  });
});

describe("E35: .ex files are import-linked by module name, not by path", () => {
  const CONTROLLER = "lib/my_app_web/controllers/user_controller.ex";
  const ROUTER = "lib/my_app_web/router_helpers.ex";
  const controller = lines("defmodule MyAppWeb.UserController do", "  def index(conn), do: conn", "end");

  it("E35: a file that uses a module another file defines is linked to it, from either side, whatever the path", () => {
    const index = indexOf({
      [CONTROLLER]: controller,
      [ROUTER]: lines("defmodule MyAppWeb.RouterHelpers do", "  def home(conn), do: MyAppWeb.UserController.index(conn)", "end"),
      "lib/misc/unrelated.ex": lines("defmodule MyApp.Unrelated do", "  def run, do: :ok", "end"),
    });
    assert.equal(importLinked(index, ROUTER, CONTROLLER), true);
    assert.equal(importLinked(index, CONTROLLER, ROUTER), true);
    assert.deepEqual(elixirImportTargets(index, ROUTER, "MyAppWeb.UserController"), [CONTROLLER]);
    assert.equal(importLinked(index, ROUTER, "lib/misc/unrelated.ex"), false);
  });

  it("E35: a use through an alias links as well", () => {
    const index = indexOf({
      [CONTROLLER]: controller,
      [ROUTER]: lines("defmodule MyAppWeb.RouterHelpers do", "  alias MyAppWeb.UserController, as: Users", "  def home(conn), do: Users.index(conn)", "end"),
    });
    assert.equal(importLinked(index, ROUTER, CONTROLLER), true);
  });

  it("E35: two files that use the same third module are not linked to each other", () => {
    const index = indexOf({
      "lib/shared/clock.ex": lines("defmodule Shared.Clock do", "  def now, do: 0", "end"),
      "lib/a.ex": lines("defmodule MyApp.A do", "  def a, do: Shared.Clock.now() + Jason.decode!(\"1\")", "end"),
      "lib/b.ex": lines("defmodule MyApp.B do", "  def b, do: Shared.Clock.now() + Jason.decode!(\"2\")", "end"),
    });
    assert.equal(importLinked(index, "lib/a.ex", "lib/shared/clock.ex"), true);
    assert.equal(importLinked(index, "lib/b.ex", "lib/shared/clock.ex"), true);
    assert.equal(importLinked(index, "lib/a.ex", "lib/b.ex"), false);
    assert.equal(importLinked(index, "lib/b.ex", "lib/a.ex"), false);
  });

  it("E35: a module name links only to the file that defines that exact name, not to a prefix or a longer name", () => {
    const index = indexOf({
      "lib/accounts.ex": lines("defmodule MyApp.Accounts do", "  def find(id), do: id", "end"),
      "lib/user.ex": lines("defmodule MyApp.Accounts.User do", "  def new, do: %{}", "end"),
      "lib/web.ex": lines("defmodule MyApp.Web do", "  def home, do: MyApp.Accounts.User.new()", "end"),
    });
    assert.equal(importLinked(index, "lib/web.ex", "lib/user.ex"), true);
    assert.equal(importLinked(index, "lib/web.ex", "lib/accounts.ex"), false);
  });

  it("E35: a .ts file and an .ex file are never linked by a module name", () => {
    const index = indexOf({
      "lib/my_app/accounts.ex": lines("defmodule MyApp.Accounts do", "  def find(id), do: id", "end"),
      "src/accounts.ts": 'import { find } from "MyApp.Accounts";\nexport const x = find;\n',
    });
    assert.equal(importLinked(index, "src/accounts.ts", "lib/my_app/accounts.ex"), false);
    assert.equal(importLinked(index, "lib/my_app/accounts.ex", "src/accounts.ts"), false);
    assert.deepEqual(elixirImportTargets(index, "src/accounts.ts", "MyApp.Accounts"), []);
  });
});

describe("E36: a pure file may use only the modules its header lists", () => {
  const rules = (imports: string, boundary = "pure") =>
    lines(
      "defmodule MyApp.Pricing.Rules do",
      '  @moduledoc """',
      "  module: [[x-pricing-rules]]",
      `  boundary: ${boundary}`,
      `  imports: ${imports}`,
      '  """',
      "",
      "  alias MyApp.Money",
      "",
      '  @doc """',
      "  owns: [[x-pricing-rules-total]]",
      '  """',
      "  def total(items) do",
      "    items |> Enum.map(&Money.cents/1) |> Enum.sum()",
      "    Map.get(items, :tax)",
      "    Jason.encode!(items)",
      '    File.read!("rates.json")',
      '    Jason.decode!("[]")',
      "  end",
      "end",
    );
  const violations = (source: string) => lintFiles({ "lib/my_app/pricing/rules.ex": source }).filter((f) => f.rule === "boundary-violation");

  it("E36: each module the header does not list gives boundary-violation at its first use, an alias included", () => {
    const found = violations(rules("Enum, Map"));
    assert.deepEqual(found.map((f) => f.line), [8, 16, 17]);
    assert.ok(found[0]!.message.includes("MyApp.Money"), found[0]!.message);
    assert.ok(found[1]!.message.includes("Jason"), found[1]!.message);
    assert.ok(found[2]!.message.includes("File"), found[2]!.message);
  });

  it("E36: no boundary-violation when the header lists every module, or when the file is not pure", () => {
    assert.deepEqual(violations(rules("Enum, Map, MyApp.Money, Jason, File")), []);
    assert.deepEqual(violations(rules("none", "io")), []);
  });

  it("E36: a header that lists none flags every module", () => {
    assert.deepEqual(violations(rules("none")).map((f) => f.line), [8, 14, 15, 16, 17]);
  });
});
