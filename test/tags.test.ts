import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTags } from "../src/tags.pure.ts";

describe("parseTags", () => {
  it("post: each known key line yields one Tag, in source order, with typed values", () => {
    const result = parseTags(
      [
        "Summary prose first.",
        "post: second written first",
        "owns: [[memod-lint]]",
        "module: [[memod-records]]",
        "boundary: pure",
        "imports: node:path, ./types.ts",
        "decided: one topic may have several owners because a pair is one concept",
        "premise: 123+1",
        "pre: input is valid",
      ].join("\n"),
    );
    assert.ok(result.ok);
    assert.deepEqual(result.tags, [
      { kind: "post", text: "second written first" },
      { kind: "owns", topic: "memod-lint" },
      { kind: "module", topic: "memod-records" },
      { kind: "boundary", pure: true },
      { kind: "imports", specifiers: ["node:path", "./types.ts"] },
      { kind: "decided", what: "one topic may have several owners", because: "a pair is one concept" },
      { kind: "premise", ref: "123+1" },
      { kind: "pre", text: "input is valid" },
    ]);
  });

  it("post: boundary io yields pure false and imports none yields no specifiers", () => {
    const result = parseTags("boundary: io\nimports: none");
    assert.ok(result.ok);
    assert.deepEqual(result.tags, [
      { kind: "boundary", pure: false },
      { kind: "imports", specifiers: [] },
    ]);
  });

  it("post: unknown keys and prose with colons are ignored, not errors", () => {
    const result = parseTags("note: this is prose\nTODO: later\nSee the docs: they explain it\nowns: [[memod-cli]]");
    assert.ok(result.ok);
    assert.deepEqual(result.tags, [{ kind: "owns", topic: "memod-cli" }]);
  });

  it("post: a comment with no tags yields an empty successful result", () => {
    assert.deepEqual(parseTags("Just a description\nover two lines."), { ok: true, tags: [] });
  });

  const malformed: [string, string][] = [
    ["owns without brackets", "owns: memod-lint"],
    ["owns with a non-kebab topic", "owns: [[MemodLint]]"],
    ["owns with a single-part topic", "owns: [[memod]]"],
    ["module without brackets", "module: memod-records"],
    ["boundary with an unknown value", "boundary: maybe"],
    ["premise that is not digits+digits", "premise: abc"],
    ["decided without because", "decided: use tags"],
  ];
  for (const [name, line] of malformed) {
    it(`post: a known key with a malformed value fails with its 1-based line (${name})`, () => {
      const result = parseTags(`Prose line one.\nowns: [[memod-ok]]\n${line}\npost: later line is fine`);
      assert.equal(result.ok, false);
      assert.ok(!result.ok);
      assert.equal(result.line, 3);
      assert.ok(result.reason.length > 0);
    });
  }
});
