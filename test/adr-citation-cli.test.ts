/**
 * Independent audit of docs/adr-citation-failures.md (74 items).
 * Each id maps to the test whose name begins with that id; variants follow it.
 * A1 A2 A3 A4 A5 A6 A7 A8: citation forms (A8 repeats every A1–A7 input).
 * N1 N2 N3 N4 N5 N6 N7 N8 N9: exact boundaries and near matches.
 * F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11: cardinality, subjects, tag scope.
 * D1 D2 D3 D4 D5 D6 D7 D8 D9 D10 D11 D12 D13: working-tree folder.
 * L1 L2 L3 L4 L5 L6 L7 L8: all extensions, language tags and members.
 * P1 P2 P3 P4 P5: plain comments, strings, prose and parse errors.
 * S1 S2 S3 S4 S5 S6 S7 S8 S9 S10 S11 S12: scope, hooks, event log, stats.
 * S3 follows bb25fe8: tagged .d.ts interfaces, types and declare consts
 * each report; bodyless declared functions in .ts and .d.ts report nothing.
 * R1 R2 R3 R4: bytes, sorting and cache freshness.
 * X1 X2 X3: differential CLI checks against aa65e3f^ (before the rule).
 * X4: lint the actual clone with its built command.
 * Not covered: none. D13 follows the explicit cwd reading in ADR 0006:
 * run inside nested/, read nested/docs/adr, report source paths relative to nested/.
 * F11 uses a detached first comment (blank line + import before any symbol).
 * P1's '#' is inside a TS comment: bare '#' is invalid TypeScript and P5
 * independently requires parse-error for invalid source. Both are tested.
 * Scratch repos and historical builds are retained, never deleted.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { command, expectLint, finding, fixture, git, header, legacyMain, lint, MAIN,
  message, readEvents, ROOT, setAside, source, stats, write } from "./adr-citation-support.ts";

const forms: Record<string, string[]> = {
  A1: ["x because y (adr-0004)"], A2: ["x because y (ADR-0004)"],
  A3: ["x because y (ADR 0004)"], A4: ["x because y (adr 0004)"],
  A5: ["adr-0004 says x because y"],
  A6: ["adr-0004 because y", "x because adr-0004"],
  A7: [".", ",", ";", ")", ":"].flatMap(end => ["(", " "].map(start => `x because y${start}adr-0004${end}`)),
};
describe("missing-adr citation contract", () => {
  for (const [id, texts] of Object.entries(forms))
    for (const [i, text] of texts.entries()) it(`${id} citation variant ${i + 1}`, () => {
      expectLint(fixture({ "src/a.ts": source(text) }), finding());
    });
  for (const [id, texts] of Object.entries(forms))
    for (const [i, text] of texts.entries()) it(`A8 existing ADR for ${id} variant ${i + 1}`, () => {
      expectLint(fixture({ "src/a.ts": source(text), "docs/adr/0004-x.md": "# Choice\n" }), "");
    });
  const near: Record<string, string[]> = {
    N1: ["ADR 4", "adr-4"], N2: ["Adr-0004", "aDR-0004", "ADr-0004"],
    N3: ["ADR-00041", "ADR-000"], N4: ["madr-0004", "xadr-0004", "1adr-0004"],
    N5: ["adr_0004", "adr--0004", "adr  0004", "adr0004", "adr:0004"],
    N6: ["adr-0004-x", "adr-0004x", "adr-0004_x", "adr-0004-", "adr-0004X", "adr-00049"],
    N7: ["-adr-0004", "_adr-0004"], N9: ["ADR-٠٠٠٤"],
  };
  for (const [id, texts] of Object.entries(near)) for (const text of texts)
    it(`${id} near match ${text}`, () => { expectLint(fixture({ "src/a.ts": source(`x because ${text}`) }), ""); });
  it("N8 near match beside a real citation", () => {
    expectLint(fixture({ "src/a.ts": source("x because ADR 4 and adr-0004") }), finding());
  });
});

describe("missing-adr finding contract", () => {
  it("F1 existing and missing numbers in one tag", () => {
    expectLint(fixture({ "src/a.ts": source("x because adr-0001 and adr-0007"), "docs/adr/0001-x.md": "" }), finding("src/a.ts", 5, "0007"));
  });
  it("F2 two missing numbers preserve citation order", () => {
    expectLint(fixture({ "src/a.ts": source("x because adr-0008 then adr-0007") }), finding("src/a.ts", 5, "0008") + finding("src/a.ts", 5, "0007"));
  });
  it("F3 repeated number in different forms gives one finding", () => {
    expectLint(fixture({ "src/a.ts": source("x because adr-0007 ADR-0007 ADR 0007") }), finding("src/a.ts", 5, "0007"));
  });
  it("F4 two symbols carry separate subjects and lines", () => {
    expectLint(fixture({ "src/a.ts": source("x because adr-0007", "first") + source("x because adr-0007", "second") }), finding("src/a.ts", 5, "0007", "first") + finding("src/a.ts", 10, "0007", "second"));
  });
  for (const number of ["0007", "0008"]) it(`F5 two tags second number ${number}`, () => {
    const text = source("x because adr-0007").replace(" */", ` * decided: z because adr-${number}\n */`);
    expectLint(fixture({ "src/a.ts": text }), finding("src/a.ts", 6, "0007") + (number === "0008" ? finding("src/a.ts", 6, "0008") : ""));
  });
  it("F6 file header has module subject and no symbol", () => {
    const dir = fixture({ "src/a.ts": header() });
    expectLint(dir, finding("src/a.ts", 1, "0009", "module"));
    const f = readEvents(dir)[0]!.findings[0]!;
    assert.equal(f.symbol, undefined, "header finding has no symbol");
    assert.equal(f.line, 1);
  });
  it("F7 header and symbol each report the same number", () => {
    expectLint(fixture({ "src/a.ts": header("x because adr-0004") + source() }), finding("src/a.ts", 1, "0004", "module") + finding("src/a.ts", 9));
  });
  for (const declaration of ["export type Choice = string;", "export interface Choice {}", "export const Choice = 1;", "export class Choice {}", "export enum Choice { One }"])
    it(`F8 symbol kind ${declaration}`, () => {
      expectLint(fixture({ "src/a.ts": source().replace("export function choose() {}", declaration) }), finding("src/a.ts", 5, "0004", "Choice"));
    });
  it("F9 malformed decided tag is not read", () => {
    const dir = fixture({ "src/a.ts": source("adr-0007") });
    const r = lint(dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^src\/a.ts:3  malformed-tag  /);
    assert.equal(r.stdout.trim().split("\n").length, 1);
    assert.doesNotMatch(r.stdout, /missing-adr/);
  });
  for (const tag of ["pre: adr-0007", "post: adr-0007", "owns: [[adr-0007]]", "module: [[adr-0007]]"])
    it(`F10 non-decided ${tag}`, () => { expectLint(fixture({ "src/a.ts": `/**\n * ${tag}\n */\nexport function choose() {}\n` }), ""); });
  it("F11 detached first doc comment without module is no header", () => {
    expectLint(fixture({ "src/a.ts": "/**\n * decided: x because adr-0007\n */\n\nimport 'node:fs';\nexport const value = 1;\n" }), "");
  });
});

describe("missing-adr folder contract", () => {
  it("D1 absent folder", () => { expectLint(fixture({ "src/a.ts": source() }), finding()); });
  it("D2 empty folder", () => {
    const dir = fixture({ "src/a.ts": source() }); fs.mkdirSync(path.join(dir, "docs/adr"), { recursive: true }); expectLint(dir, finding());
  });
  it("D3 folder path is a file", () => { expectLint(fixture({ "src/a.ts": source(), "docs/adr": "not a folder" }), finding()); });
  const wrong: Record<string, string[]> = {
    D4: ["adr/0004-x.md", "doc/adr/0004-x.md", "docs/decisions/0004-x.md", "docs/adr/sub/0004-x.md"],
    D5: ["docs/adr/4-title.md", "docs/adr/04-title.md", "docs/adr/00041-title.md"],
    D6: ["docs/adr/0004.md", "docs/adr/0004-.md", "docs/adr/0004-title.txt", "docs/adr/0004-title.md.bak", "docs/adr/0004-title.MD"],
    D11: ["docs/adr/0005-x.md"],
  };
  for (const [id, files] of Object.entries(wrong)) for (const file of files)
    it(`${id} nonmatching ADR ${file}`, () => { expectLint(fixture({ "src/a.ts": source(), [file]: "# Choice\n" }), finding()); });
  for (const title of ["title", "the.v2 plan", "123"]) it(`D7 valid title ${title}`, () => {
    expectLint(fixture({ "src/a.ts": source(), [`docs/adr/0004-${title}.md`]: "" }), "");
  });
  it("D8 matching directory is not an ADR file", () => {
    const dir = fixture({ "src/a.ts": source() }); fs.mkdirSync(path.join(dir, "docs/adr/0004-x.md"), { recursive: true }); expectLint(dir, finding());
  });
  it("D9 duplicate ADR numbers exist", () => { expectLint(fixture({ "src/a.ts": source(), "docs/adr/0004-a.md": "", "docs/adr/0004-b.md": "" }), ""); });
  for (const ignored of [false, true]) it(`D10 ${ignored ? "ignored" : "untracked"} ADR counts`, () => {
    const dir = fixture({ "src/a.ts": source(), ...(ignored ? { ".gitignore": "docs/adr/\n" } : {}) });
    write(dir, { "docs/adr/0004-x.md": "" });
    assert.equal(git(dir, "ls-files", "docs/adr/0004-x.md"), "");
    if (ignored) assert.match(git(dir, "check-ignore", "docs/adr/0004-x.md"), /0004-x.md/);
    expectLint(dir, "");
  });
  it("D10 tracked ADR absent from working tree does not count", () => {
    const dir = fixture({ "src/a.ts": source(), "docs/adr/0004-x.md": "" }); setAside(dir, "docs/adr/0004-x.md"); expectLint(dir, finding());
  });
  it("D12 adding and removing an ADR between warm runs", () => {
    const dir = fixture({ "src/a.ts": source() }); expectLint(dir, finding());
    write(dir, { "docs/adr/0004-x.md": "" }); expectLint(dir, "");
    setAside(dir, "docs/adr/0004-x.md"); expectLint(dir, finding());
  });
  it("D13 run inside nested uses nested/docs/adr and nested source paths", () => {
    const dir = fixture({ "nested/src/a.ts": source(), "docs/adr/0004-root.md": "" });
    const cwd = path.join(dir, "nested"); expectLint(cwd, finding());
    write(dir, { "nested/docs/adr/0004-local.md": "" }); expectLint(cwd, "");
  });
});

const languageCases: Array<{ id: string; ext: string; body: string; head?: string; label?: string; symbol: string; line: number }> = [
  ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map(ext => ({ id: "L1", ext, body: ext === "cjs" ? source("x because adr-0007").replace("export function", "function") : source("x because adr-0007"), head: header("x because adr-0007"), symbol: "choose", line: 5 })),
  { id: "L2", ext: "ex", body: 'defmodule Policy do\n  @doc """\n  owns: [[x-intent-policy]]\n  decided: x because adr-0007\n  """\n  def choose(), do: :ok\nend\n', head: 'defmodule Policy do\n  @moduledoc """\n  module: [[x-file-policy]]\n  decided: x because adr-0007\n  """\nend\n', symbol: "choose", line: 6 },
  { id: "L2", ext: "ex", label: "private", body: 'defmodule Policy do\n  # owns: [[x-intent-policy]]\n  # decided: x because adr-0007\n  defp choose(), do: :ok\nend\n', symbol: "choose", line: 4 },
  { id: "L3", ext: "kt", body: source("x because adr-0007").replace("export function choose() {}", "fun choose() {}"), head: header("x because adr-0007"), symbol: "choose", line: 5 },
  { id: "L4", ext: "rs", body: "/// owns: [[x-intent-policy]]\n/// decided: x because adr-0007\npub fn choose() {}\n", head: "//! module: [[x-file-policy]]\n//! decided: x because adr-0007\n", symbol: "choose", line: 3 },
  { id: "L5", ext: "swift", body: "/// owns: [[x-intent-policy]]\n/// decided: x because adr-0007\nfunc choose() {}\n", head: "/// module: [[x-file-policy]]\n/// decided: x because adr-0007\n", symbol: "choose", line: 3 },
  { id: "L6", ext: "zig", body: "/// owns: [[x-intent-policy]]\n/// decided: x because adr-0007\npub fn choose() void {}\n", head: "//! module: [[x-file-policy]]\n//! decided: x because adr-0007\n", symbol: "choose", line: 3 },
];
describe("missing-adr language contract", () => {
  for (const c of languageCases) for (const kind of ["body", "head"] as const) {
    if (!c[kind]) continue;
    for (const present of [false, true]) it(`${c.id} ${c.ext} ${"label" in c ? c.label : "public"} ${kind} ADR ${present ? "present" : "missing"}`, () => {
      const file = `src/a.${c.ext}`;
      const dir = fixture({ [file]: c[kind]!, ...(present ? { "docs/adr/0007-x.md": "" } : {}) });
      expectLint(dir, present ? "" : finding(file, kind === "head" ? 1 : c.line, "0007", kind === "head" ? "module" : c.symbol));
    });
  }
  for (const [ext, body] of [
    ["rs", "pub struct Policy;\nimpl Policy {\n /// decided: x because adr-0007\n pub fn choose() {}\n}\n"],
    ["swift", "struct Policy {}\nextension Policy {\n /// decided: x because adr-0007\n func choose() {}\n}\n"],
  ]) it(`L7 ${ext} member tags are not linted`, () => { expectLint(fixture({ [`src/a.${ext}`]: body! }), ""); });
  for (const [ext, body] of [
    ["ts", source("x because adr-\n * 0007")],
    ["rs", "/// owns: [[x-intent-policy]]\n/// decided: x because adr-\n/// 0007\npub fn choose() {}\n"],
    ["swift", "/// owns: [[x-intent-policy]]\n/// decided: x because adr-\n/// 0007\nfunc choose() {}\n"],
  ]) it(`L8 ${ext} comment prefixes do not join a split citation`, () => { expectLint(fixture({ [`src/a.${ext}`]: body! }), ""); });
  it("L8 star prefix on an intact decided line preserves citation", () => { expectLint(fixture({ "src/a.ts": source("x because adr-0007") }), finding("src/a.ts", 5, "0007")); });
});

describe("missing-adr comment contract", () => {
  for (const comment of ["// decided: x because adr-0007", "/* decided: x because adr-0007 */", "/*\n# decided: x because adr-0007\n*/"])
    it(`P1 plain comment ${JSON.stringify(comment)}`, () => { expectLint(fixture({ "src/a.ts": `${comment}\nexport const value = 1;\n` }), ""); });
  it("P1 bare hash in TypeScript is invalid source (P5)", () => {
    const r = lint(fixture({ "src/a.ts": "# decided: x because adr-0007\n" }));
    assert.equal(r.status, 1); assert.match(r.stdout, /parse-error/); assert.doesNotMatch(r.stdout, /missing-adr/);
  });
  it("P2 strings and template literals are not tags", () => {
    expectLint(fixture({ "src/a.ts": 'export const a = "decided: x because adr-0007";\nexport const b = `decided: x because adr-0007`;\nexport const c = "adr-0007";\n' }), "");
  });
  it("P3 doc prose is not a tag", () => { expectLint(fixture({ "src/a.ts": "/** Chosen in adr-0007. */\nexport const value = 1;\n" }), ""); });
  it("P4 markdown and JSON are not source tags", () => { expectLint(fixture({ "README.md": "decided: x because adr-0007", "docs/adr/0001-x.md": "decided: x because adr-0007", "choice.json": '{"decided":"x because adr-0007"}' }), ""); });
  it("P5 unparseable source gives only parse-error", () => {
    const r = lint(fixture({ "src/a.ts": source("x because adr-0007").replace("export function choose() {}", "export function (") }));
    assert.equal(r.status, 1); assert.match(r.stdout, /^src\/a.ts:\d+  parse-error  /);
    assert.ok(r.stdout.trim().split("\n").every(row => /^src\/a.ts:\d+  parse-error  /.test(row)), r.stdout); assert.doesNotMatch(r.stdout, /missing-adr/);
  });
  it("P5 recoverable parse error must not emit a missing-adr finding", () => {
    const r = lint(fixture({ "src/a.ts": source("x because adr-0007") + "export function (\n" }));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /parse-error/);
    assert.doesNotMatch(r.stdout, /missing-adr/, "invalid source must produce parse-error findings only");
    assert.ok(r.stdout.trim().split("\n").every(row => /^src\/a.ts:\d+  parse-error  /.test(row)), r.stdout);
  });
});

describe("missing-adr scope and accounting contract", () => {
  it("S1 clean committed source is checked", () => {
    const dir = fixture({ "src/a.ts": source() }); assert.equal(git(dir, "status", "--porcelain"), ""); expectLint(dir, finding());
  });
  it("S2 only limits findings and exit status", () => {
    const dir = fixture({ "src/a.ts": source(), "src/b.ts": source("x because adr-0007").replace("x-intent-policy", "x-secondary-policy") });
    expectLint(dir, finding(), "--only", "src/a.ts");
    const clean = fixture({ "src/a.ts": source("x because policy"), "src/b.ts": source().replace("x-intent-policy", "x-secondary-policy") });
    expectLint(clean, "", "--only", "src/a.ts");
  });
  for (const file of ["test/a.test.ts", "dist/a.ts"]) it(`S3 tag-exempt file ${file} still checks citations`, () => {
    expectLint(fixture({ [file]: source() }), finding(file));
  });
  for (const [kind, name, declaration] of [
    ["interface", "Policy", "export interface Policy { value: string; }"],
    ["type", "Choice", "export type Choice = string;"],
    ["declare const", "choice", "export declare const choice: string;"],
  ] as const) it(`S3 indexed .d.ts ${kind} still checks citations`, () => {
    expectLint(fixture({ "src/a.d.ts": source().replace("export function choose() {}", declaration) }), finding("src/a.d.ts", 5, "0004", name));
  });
  it("S3 bodyless declared functions have no readable tags in .ts or .d.ts", () => {
    const text = source().replace("export function choose() {}", "export declare function choose(): void;");
    expectLint(fixture({ "src/a.ts": text, "src/a.d.ts": text }), "");
  });
  it("S3 copied app is not indexed", () => {
    expectLint(fixture({ "apps/base/src/a.ts": source("x because policy"), "apps/copy/package.json": '{"memod":{"copyOf":"apps/base"}}', "apps/copy/src/a.ts": source() }), "");
  });
  for (const fix of ["correct", "add"]) it(`S4 only finding determines exit status; ${fix} fixes it`, () => {
    const dir = fixture({ "src/a.ts": source(), "docs/adr/0005-x.md": "" }); expectLint(dir, finding());
    write(dir, fix === "correct" ? { "src/a.ts": source("x because adr-0005") } : { "docs/adr/0004-x.md": "" }); expectLint(dir, "");
  });
  it("S5 pre-commit blocks and Claude hook advises without topic help", () => {
    const dir = fixture({ "src/a.ts": source("x because policy") }); write(dir, { "src/a.ts": source() }); git(dir, "add", "src/a.ts");
    const pre = command(dir, ["hook", "pre-commit"]); assert.equal(pre.status, 1);
    assert.ok((pre.stdout + pre.stderr).includes(finding().trim()));
    assert.doesNotMatch(pre.stdout + pre.stderr, /memod topics|choose a topic/i);
    const edit = command(dir, ["hook", "claude"], MAIN, JSON.stringify({ tool_input: { file_path: path.join(dir, "src/a.ts") } }));
    assert.equal(edit.status, 0, edit.stderr);
    const out = JSON.parse(edit.stdout); const context = out.hookSpecificOutput.additionalContext;
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.ok(context.includes(finding().trim()), context); assert.doesNotMatch(context, /memod topics|choose a topic/i);
  });
  it("S6 finding event preserves file line symbol rule and message", () => {
    const dir = fixture({ "src/a.ts": source() }); expectLint(dir, finding());
    const events = readEvents(dir); assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.findings, [{ rule: "missing-adr", file: "src/a.ts", line: 5, symbol: "choose", message: message("0004") }]);
  });
  it("S7 stats counts one raised missing ADR", () => {
    const dir = fixture({ "src/a.ts": source() }); expectLint(dir, finding()); assert.deepEqual(stats(dir), ["missing-adr: raised 1"]);
  });
  for (const fix of ["correct", "add"]) it(`S8 ${fix} resolves once as fixed`, () => {
    const dir = fixture({ "src/a.ts": source(), "docs/adr/0005-x.md": "" }); expectLint(dir, finding());
    write(dir, fix === "correct" ? { "src/a.ts": source("x because adr-0005") } : { "docs/adr/0004-x.md": "" });
    expectLint(dir, ""); assert.deepEqual(stats(dir), ["missing-adr: raised 1, resolved fixed 1"]);
    expectLint(dir, ""); assert.deepEqual(stats(dir), ["missing-adr: raised 1, resolved fixed 1"]);
    assert.deepEqual(readEvents(dir).map(e => e.resolved.map(r => r.outcome)), [[], ["fixed"], []]);
  });
  for (const change of ["symbol", "tag"]) it(`S9 removing ${change} resolves as fixed once`, () => {
    const dir = fixture({ "src/a.ts": source() }); expectLint(dir, finding());
    write(dir, { "src/a.ts": change === "symbol" ? "/** owns: [[x-surviving-policy]] */\nexport const survivor = 1;\n" : source().replace(" * decided: x because y (adr-0004)\n", "") });
    expectLint(dir, ""); expectLint(dir, "");
    assert.deepEqual(stats(dir), ["missing-adr: raised 1, resolved fixed 1"]);
    assert.deepEqual(readEvents(dir).map(e => e.resolved.map(r => r.outcome)), [[], ["fixed"], []]);
  });
  it("S10 two missing numbers intentionally share one stats key", () => {
    const dir = fixture({ "src/a.ts": source("x because adr-0007 and adr-0008") });
    expectLint(dir, finding("src/a.ts", 5, "0007") + finding("src/a.ts", 5, "0008"));
    assert.deepEqual(stats(dir), ["missing-adr: raised 1"], "rule/file/symbol/topic key counts two messages as one raised");
  });
  it("S11 whole run after only does not resolve an unchanged citation", () => {
    const dir = fixture({ "src/a.ts": source() }); expectLint(dir, finding(), "--only", "src/a.ts"); expectLint(dir, finding());
    assert.deepEqual(readEvents(dir).map(e => e.resolved), [[], []]); assert.deepEqual(stats(dir), ["missing-adr: raised 1"]);
  });
  it("S12 repeated decided tags dedupe both printed and logged findings", () => {
    const dir = fixture({ "src/a.ts": source().replace(" */", " * decided: x because y (adr-0004)\n */") });
    expectLint(dir, finding("src/a.ts", 6)); assert.equal(readEvents(dir)[0]!.findings.length, 1);
  });
});

describe("missing-adr determinism contract", () => {
  it("R1 identical runs print identical bytes", () => {
    const dir = fixture({ "src/a.ts": source() }); const first = expectLint(dir, finding()); const second = expectLint(dir, finding()); assert.equal(first.stdout, second.stdout);
  });
  it("R2 file creation order does not affect bytes", () => {
    const a = { "src/a.ts": source(), "src/b.ts": source("x because adr-0007").replace("x-intent-policy", "x-secondary-policy") };
    const first = expectLint(fixture(a), finding() + finding("src/b.ts", 5, "0007"));
    const second = expectLint(fixture(Object.fromEntries(Object.entries(a).reverse())), first.stdout); assert.equal(first.stdout, second.stdout);
  });
  it("R3 file line rule sort and same-line citation order", () => {
    const dir = fixture({ "src/z.ts": source(), "src/a.ts": source("x because adr-0008 then adr-0007") + source("x because adr-0004", "later") });
    // Force an untagged export on the same declaration to exercise rule ordering.
    write(dir, { "src/z.ts": source().replace(" * owns: [[x-intent-policy]]\n", "") });
    const r = lint(dir); assert.equal(r.status, 1);
    const rows = r.stdout.trim().split("\n");
    assert.deepEqual(rows.slice(0, 4), [finding("src/a.ts", 5, "0008").trim(), finding("src/a.ts", 5, "0007").trim(), finding("src/a.ts", 10, "0004", "later").trim(), finding("src/z.ts", 4).trim()]);
    assert.match(rows[4]!, /^src\/z.ts:4  untagged-export  /); assert.equal(rows.length, 5);
  });
  it("R4 warm cache reads tags unchanged and ADR folder fresh", () => {
    const dir = fixture({ "src/a.ts": source() }); expectLint(dir, finding()); expectLint(dir, finding());
    write(dir, { "docs/adr/0004-x.md": "" }); expectLint(dir, "");
    assert.equal(git(dir, "diff", "--", "src/a.ts"), "", "source was never edited");
  });
});

describe("missing-adr other commands contract", () => {
  it("X1 no citation leaves every other rule's CLI behavior unchanged", () => {
    const dir = fixture({ "src/a.ts": "/** owns: [[x-shared-policy]] */\nexport const one = 1;\n", "src/b.ts": "/** owns: [[x-shared-policy]] */\nexport const two = 2;\n", "src/broken.ts": "export function (", "src/bad.ts": "/** owns: invalid */\nexport const bad = 1;\n", "src/pure.ts": "/**\n * module: [[x-purity-policy]]\n * boundary: pure\n * imports: none\n */\nimport fs from 'node:fs';\nexport const disk = fs;\n" });
    write(dir, { "src/loose.ts": "export const loose = 1;\n", "src/chat.ts": "/** owns: [[x-chat-run-chat]] */\nexport function runChat() {}\n" });
    const current = lint(dir); const old = command(dir, ["lint"], legacyMain());
    assert.deepEqual(current, old);
    for (const rule of ["duplicate-owner", "parse-error", "malformed-tag", "boundary-violation", "untagged-export", "filler-topic"]) assert.ok(current.stdout.includes(rule), rule);
    // Use the existing CLI convention: a fake mem executable supplies stale
    // fleet-memory input, without contacting the user's actual memory tool.
    const bin = path.join(dir, ".git", "fake-bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "mem"), "#!/bin/sh\nprintf '%s\\n' '<memo>' '<items>' 'old policy (superseded by 2+1)' '</items>' '</memo>'\n", { mode: 0o755 });
    write(dir, { "src/premise.ts": "/**\n * owns: [[x-fleet-policy]]\n * premise: 1+1\n */\nexport function policy() {}\n" });
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const withPremise = command(dir, ["lint"], MAIN, undefined, env);
    assert.deepEqual(withPremise, command(dir, ["lint"], legacyMain(), undefined, env));
    assert.match(withPremise.stdout, /stale-premise/);
    // stale-verification is covered in a separate manifest fixture below.
    const verified = fixture({ "src/a.ts": "/**\n * owns: [[x-checked-policy]]\n * verified: check-policy\n */\nexport function choose() {}\n", "memod.checks.json": '{"check-policy":{"run":"true","covered":{"src/a.ts#choose":"wrong"}}}' });
    const now = lint(verified); assert.deepEqual(now, command(verified, ["lint"], legacyMain())); assert.match(now.stdout, /stale-verification/);
  });
  for (const missing of [true, false]) it(`X2 graph bytes unchanged with citation ${missing ? "missing" : "present"}`, () => {
    const dir = fixture({ "src/a.ts": source(), ...(missing ? {} : { "docs/adr/0004-x.md": "" }) });
    const current = command(dir, ["graph"]); assert.equal(current.status, 0); assert.deepEqual(current, command(dir, ["graph"], legacyMain()));
  });
  it("X3 topics report uses path history are unchanged", () => {
    const dir = fixture({ "src/a.ts": source(), "src/b.ts": "import { choose } from './a.ts';\n/** owns: [[x-calling-policy]] */\nexport function call() { choose(); }\n" });
    for (const args of [["topics"], ["report"], ["uses", "src/a.ts"], ["path", "src/b.ts", "src/a.ts"], ["history", "src/a.ts:choose"]]) {
      const current = command(dir, args); assert.equal(current.status, 0, args.join(" ") + current.stderr); assert.deepEqual(current, command(dir, args, legacyMain()), args.join(" "));
    }
  });
  it("X4 actual clone lint has no unresolved ADR citation", () => {
    const r = lint(ROOT); assert.equal(r.status, 0, r.stdout + r.stderr); assert.doesNotMatch(r.stdout, /missing-adr/);
  });
});
