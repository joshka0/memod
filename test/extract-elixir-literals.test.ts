import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lines, read, runAndMarker } from "./elixir-support.ts";

/** `body` sits inside `def run`; the module is read correctly when `run` and the later `marker` are both found, `marker` on its own line. */
const intact = (body: string[]) => {
  const r = runAndMarker(body);
  assert.deepEqual(r.names, ["run", "marker"]);
  assert.equal(r.markerLine, r.expectedLine);
};

describe("E14: do, end and fn nest; look-alikes open and close nothing", () => {
  it("E14: do ... end and fn ... end nest, so a function after them is found", () => {
    intact(["Enum.map(range, fn row ->", "  if row.ok do", "    row", "  end", "end)"]);
  });

  const lookalikes: [string, string[]][] = [
    ["a keyword do: in a call", ["if_ok = fetch(range, do: 1)"]],
    ["a keyword list with do:, end: and fn:", ["opts = [do: 1, end: 2, fn: 3]"]],
    ["the atom :end", ["Keyword.get(range, :end)"]],
    ["the atoms :do and :fn", ["Keyword.put(range, :do, 1)", "Keyword.put(range, :fn, 2)"]],
    ["a field range.end", ["last = range.end"]],
    ["names end_date, done and do_work", ["end_date = range.last", "done = true", "do_work(end_date, done)"]],
    ["a keyword end: in a keyword call", ["Range.new(first: 1, end: 5)"]],
    ["a one-line if with do: and else:", ["if range.ok, do: :yes, else: :no"]],
  ];
  for (const [name, body] of lookalikes)
    it(`E14: ${name} opens and closes nothing`, () => {
      intact(body);
    });

  it("E14: one-line defs with do:, end: and fn: keywords and atoms are each found", () => {
    const source = lines(
      "defmodule MyApp.Report do", // 1
      "  def opts, do: [do: 1, end: 2, fn: 3]", // 2
      "  def flags, do: [:do, :end, :fn]", // 3
      "  def span(end_date, done), do: do_work(end_date, done)", // 4
      "  def last(range), do: range.end", // 5
      "  def marker, do: :ok", // 6
      "end",
    );
    assert.deepEqual(read(source).symbols.map((s) => [s.symbol, s.line]), [["opts", 2], ["flags", 3], ["span", 4], ["last", 5], ["marker", 6]]);
  });
});

describe("E15: text that holds keywords or quotes changes nothing", () => {
  const hidden: [string, string[]][] = [
    ["a string", ['label = "wait for the end of the do loop with def fake(x), do: x"']],
    ["a string with escaped quotes", ['label = "say \\"end\\" and do"']],
    ["a charlist", ["label = 'end do fn def fake'"]],
    ["a heredoc with a lone quote and a def", ['text = """', "end", "def fake(x), do: x", '"', '"""']],
    ["a charlist heredoc", ["text = '''", "end do fn", "'''"]],
    ["a ~s sigil", ["pattern = ~s(end do fn def fake)"]],
    ["a ~r sigil with a quote", ['pattern = ~r/end do fn "quote/']],
    ["a ~w sigil", ["words = ~w[do end fn def]"]],
    ["a ~H heredoc sigil", ['html = ~H"""', '<div class="end"> do fn </div>', "def fake(x), do: x", '"""']],
    ["a comment line", ["# end do fn def fake(x), do: x"]],
    ["a trailing comment with a quote", ['value = 1 # end "unclosed']],
  ];
  for (const [name, body] of hidden)
    it(`E15: ${name} does not change the structure`, () => {
      intact(body);
    });

  const chars: [string, string[]][] = [
    ['?"', ['if char == ?" do', "  :quote", "end"]],
    ["?'", ["if char == ?' do", "  :apostrophe", "end"]],
    ["?#", ["if char == ?# do", "  :hash", "end"]],
    ["?\\\\", ["if char == ?\\\\ do", "  :backslash", "end"]],
    ["all four in one list", ['chars = [?", ?\', ?#, ?\\\\]', "if chars do", "  :ok", "end"]],
  ];
  for (const [name, body] of chars)
    it(`E15: the char literal ${name} is not a quote or comment`, () => {
      intact(body);
    });

  it('E15: a ? that ends a name is not a char literal (valid?("x"), empty?(list))', () => {
    intact(['if valid?("x") do', "  :ok", "end", "if empty?(list) and done?(item) do", "  :empty", "end", `ok = valid?("it's")`]);
  });
});

describe("E16: interpolation inside literals", () => {
  const interpolated: [string, string[]][] = [
    ["a string with a } of its own", ['label = "a #{f("}")} b"']],
    ["the literal ends at its real end", ['if label == "a #{f("}")} b" do', "  :ok", "end"]],
    ["a fn with an end string", ['label = "total #{Enum.map(items, fn i -> "end #{i}" end)} done"']],
    ["an escaped quote in a string", ['label = "q #{String.replace(s, "\\"", "")} done"']],
    ["nested interpolation", ['label = "a #{"b #{"}"} c"} d"']],
    ["do and end strings in an inline if", ['label = "x #{if a, do: "end", else: "do"} y"']],
    ["a ~s sigil", ['label = ~s(a #{f("}")} b)']],
    ["a heredoc", ['text = """', 'total: #{f("}")}', '"""']],
  ];
  for (const [name, body] of interpolated)
    it(`E16: ${name}`, () => {
      intact(body);
    });

  it("E16: an uppercase sigil has no interpolation, so #{ without a } does not swallow the rest", () => {
    intact(["raw = ~S(a #{b)", "if raw do", "  :ok", "end"]);
  });
});

describe("E17: a sigil ends at its first closing delimiter, with its modifiers", () => {
  const sigils = ["~s[a(b]", "~s<a>", "~s|a|", "~r/a/iu", "~w(a b)a", "~s(smile :( ok)", "~s{open { brace}", "~r/end do fn/iu"];
  for (const sigil of sigils)
    it(`E17: ${sigil} ends where it ends`, () => {
      intact([`if Regex.match?(${sigil}, s) do`, "  :ok", "end"]);
    });

  it("E17: a sigil on one line is followed by code that opens a block", () => {
    intact(["words = ~w(a b)a", "Enum.each(words, fn w ->", "  IO.puts(w)", "end)"]);
  });
});
