import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, lines, read } from "./elixir-support.ts";

describe("E1-E5: file header from the @moduledoc of the first module", () => {
  it("E1: a heredoc @moduledoc with module: is the header, after comments, use and alias lines", () => {
    const r = read(
      lines(
        "# Copyright 2026 Acme",
        "defmodule MyApp.Ledger do",
        "  use GenServer",
        "  alias MyApp.Repo",
        "  # internal note",
        '  @moduledoc """',
        "  Books for the ledger.",
        "",
        "  module: [[x-ledger]]",
        "  premise: 55+1",
        '  """',
        "",
        "  def post(entry), do: entry",
        "end",
      ),
    );
    assert.equal(r.file.header?.module, "x-ledger");
    assert.deepEqual(r.file.header?.tags.filter((t) => t.kind === "premise"), [{ kind: "premise", ref: "55+1" }]);
    assert.equal(r.file.file, FILE);
    assert.deepEqual(r.problems, []);
  });

  it("E1: a one-line string @moduledoc with module: is the header", () => {
    const r = read(lines("defmodule MyApp.Ledger do", '  @moduledoc "module: [[x-ledger]]"', "", "  def post(entry), do: entry", "end"));
    assert.equal(r.file.header?.module, "x-ledger");
  });

  it("E1: a ~S heredoc sigil @moduledoc with module: is the header", () => {
    const r = read(lines("defmodule MyApp.Ledger do", '  @moduledoc ~S"""', "  Books.", "  module: [[x-ledger]]", '  """', "", "  def post(entry), do: entry", "end"));
    assert.equal(r.file.header?.module, "x-ledger");
  });

  it("E2: a @moduledoc with no module: tag gives no header, also when it holds other tags", () => {
    const prose = read(lines("defmodule MyApp.Ledger do", '  @moduledoc """', "  Books.", "  boundary: pure", "  imports: Enum", '  """', "  def post(entry), do: entry", "end"));
    assert.equal(prose.file.header, undefined);
    assert.deepEqual(prose.problems, []);
  });

  it("E2: @moduledoc false and no @moduledoc give no header", () => {
    assert.equal(read(lines("defmodule MyApp.Ledger do", "  @moduledoc false", "  def post(entry), do: entry", "end")).file.header, undefined);
    assert.equal(read(lines("defmodule MyApp.Ledger do", "  def post(entry), do: entry", "end")).file.header, undefined);
  });

  it("E3: boundary: pure sets the header pure; boundary: io and a missing boundary do not", () => {
    const head = (extra: string[]) => read(lines("defmodule MyApp.Ledger do", '  @moduledoc """', "  module: [[x-ledger]]", ...extra, '  """', "end")).file.header;
    assert.equal(head(["  boundary: pure"])?.pure, true);
    assert.equal(head(["  boundary: io"])?.pure, false);
    assert.equal(head([])?.pure, false);
  });

  it("E3: imports: lists the allowed imports in order, and prose lines are ignored without a finding", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do",
        '  @moduledoc """',
        "  Pure ledger math. Note: totals are in cents.",
        "  See also: the accounting guide",
        "  module: [[x-ledger]]",
        "  boundary: pure",
        "  imports: Enum, Map",
        '  """',
        "end",
      ),
    );
    assert.deepEqual(r.file.header?.allowedImports, ["Enum", "Map"]);
    assert.equal(r.file.header?.pure, true);
    assert.deepEqual(r.problems, []);
  });

  it("E4: a malformed header tag gives one malformed-tag finding at the file line of that tag line", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do", // 1
        "  use GenServer", // 2
        "", // 3
        '  @moduledoc """', // 4
        "  Books.", // 5
        "  module: [[x-ledger]]", // 6
        "  boundary: maybe", // 7
        '  """', // 8
        "end",
      ),
    );
    assert.deepEqual(r.problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 7]]);
  });

  it("E4: the line is counted from the top of the file when comments and blank lines come first, and the tag is indented deeper", () => {
    const r = read(lines("# one", "# two", "", "defmodule MyApp.Ledger do", '  @moduledoc """', "  module: [[x-ledger]]", "        boundary: maybe", '  """', "end"));
    assert.deepEqual(r.problems.map((p) => [p.rule, p.line]), [["malformed-tag", 7]]);
  });

  it("E5: the @moduledoc of a nested module is not the header", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do",
        "  defmodule Inner do",
        '    @moduledoc """',
        "    module: [[x-inner]]",
        "    boundary: pure",
        '    """',
        "  end",
        "end",
      ),
    );
    assert.equal(r.file.header, undefined);
  });

  it("E5: the @moduledoc of a second top-level module is not the header", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do",
        "  def post(entry), do: entry",
        "end",
        "",
        "defmodule MyApp.Ledger.Audit do",
        '  @moduledoc """',
        "  module: [[x-audit]]",
        '  """',
        "end",
      ),
    );
    assert.equal(r.file.header, undefined);
  });

  it("E5: a later module's @moduledoc does not change the real header", () => {
    const r = read(
      lines(
        "defmodule MyApp.Ledger do",
        '  @moduledoc """',
        "  module: [[x-ledger]]",
        '  """',
        "  defmodule Inner do",
        '    @moduledoc """',
        "    module: [[x-inner]]",
        "    boundary: pure",
        "    imports: Evil",
        '    """',
        "  end",
        "end",
        "",
        "defmodule MyApp.Other do",
        '  @moduledoc "module: [[x-other]]"',
        "end",
      ),
    );
    assert.equal(r.file.header?.module, "x-ledger");
    assert.equal(r.file.header?.pure, false);
    assert.deepEqual(r.file.header?.allowedImports, []);
  });
});
