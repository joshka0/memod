import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { shapingVersions, type Version } from "../src/history.pure.ts";
import { LANGUAGES } from "./code-hash-history-support.ts";

describe("G149 G154: the same hash property across every source extension and doc form", () => {
  for (const lang of LANGUAGES) it(`${lang.name}: prose preserves both hashes; a code edit changes only g`, () => {
    // Deterministic generated examples; the oracle is ADR 0004, never a reader body.
    for (let n = 2; n <= 17; n++) {
      const read = (source: string) => {
        const r = lang.read(lang.file, source);
        assert.deepEqual(r.problems, []);
        assert.deepEqual(r.symbols.map((s) => s.symbol), ["f", "g"]);
        for (const s of r.symbols) assert.match(s.codeHash, /^[0-9a-f]{16}$/);
        return r.symbols.map((s) => s.codeHash);
      };
      const base = read(lang.source("Original prose.", n));
      assert.deepEqual(read(lang.source(`Edited prose ${n}: café {} ;.`, n)), base);
      const code = read(lang.source("Original prose.", n + 100));
      assert.equal(code[0], base[0]);
      assert.notEqual(code[1], base[1]);
    }
  });

  for (const lang of LANGUAGES.filter((l) => /src\/a\.[cm]?[jt]sx?$/.test(l.file))) it(`G149: ${lang.name} hashes the exact statement text, including export`, () => {
    const records = lang.read(lang.file, lang.source()).symbols;
    for (const [i, name] of ["f", "g"].entries()) {
      const statement = `${lang.name === "cjs" ? "" : "export "}function ${name}() {\n  return ${i + 1};\n}`;
      assert.equal(records[i]!.codeHash, createHash("sha256").update(statement).digest("hex").slice(0, 16));
    }
  });
});

// The public predicate can compare merges even though git --follow currently
// omits conflict-resolving merges from the CLI's input versions (G161).

it("ADR 0004: a version must differ from every parent; missing symbols and files count as no code", () => {
  const lang = LANGUAGES[0]!;
  const records = lang.read(lang.file, lang.source());
  const changed = lang.read(lang.file, lang.source("Original prose.", 3));
  const absent = lang.read(lang.file, "");
  const version = (sha: string, now: typeof records, parents: Version["parents"]): Version => ({ sha, date: "2026-11-12", subject: sha, records: now, parents });
  const root = version("root", records, []);
  for (const [parents, expected] of [
    [[changed, records], false],
    [[records, changed], false],
    [[changed, undefined], true],
    [[undefined, absent], true],
  ] as const) {
    const merge = version("merge", records, parents);
    assert.deepEqual(shapingVersions([root, merge], "g").shown.map((v) => v.sha), expected ? ["root", "merge"] : ["root"]);
  }
});
