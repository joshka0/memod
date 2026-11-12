import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { lint, requiresTags } from "../src/lint.pure.ts";
import type { Finding, FileRecord, Index, MemoRef, SymbolRecord, Tag, TopicSlug } from "../src/types.ts";
import { commitAll, findings, makeRepo, memod, write } from "./support.ts";

const header = (module: string, boundary: "pure" | "io", imports = "none") =>
  `/**\n * module: [[${module}]]\n * boundary: ${boundary}\n * imports: ${imports}\n */\n`;
const owner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;

describe("memod lint: problems", () => {
  const cases: [string, string, string][] = [
    ["parse-error", "export function (\n", "src/broken.ts"],
    ["malformed-tag", "/**\n * owns: not-a-topic\n */\nexport function f() {}\n", "src/bad.ts"],
  ];
  for (const [rule, source, file] of cases) {
    it(`post: every problem in the Index is a finding (${rule})`, () => {
      const repo = makeRepo({ [file]: source });
      try {
        const r = memod(repo.dir, "lint");
        assert.equal(r.status, 1);
        assert.ok(findings(r.stdout).some((f) => f.rule === rule && f.file === file), r.stdout);
      } finally {
        repo.cleanup();
      }
    });
  }

  it("post: a malformed-tag finding points at the file line of the bad tag", () => {
    const repo = makeRepo({ "src/bad.ts": "/**\n * owns: [[x-ok-thing]]\n * boundary: sometimes\n */\nexport function f() {}\n" });
    try {
      const f = findings(memod(repo.dir, "lint").stdout).find((x) => x.rule === "malformed-tag");
      assert.equal(f?.line, 3);
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod lint: duplicate-owner", () => {
  it("post: duplicate-owner on each owner when owners of one topic sit in more than one file", () => {
    const repo = makeRepo({
      "src/a.ts": `${owner("x-session-token")}export function issue() {}\n`,
      "src/b.ts": `${owner("x-session-token")}export function revoke() {}\n`,
      "src/c.ts": `${owner("x-other-thing")}export function unrelated() {}\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      const dups = findings(r.stdout).filter((f) => f.rule === "duplicate-owner");
      assert.deepEqual(dups.map((f) => f.file).sort(), ["src/a.ts", "src/b.ts"]);
    } finally {
      repo.cleanup();
    }
  });

  it("decided: one topic may have several owners in one file without a finding", () => {
    const repo = makeRepo({
      "src/codec.ts": `${owner("x-codec-wire")}export function parse() {}\n\n${owner("x-codec-wire")}export function format() {}\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.stdout.trim(), "");
      assert.equal(r.status, 0);
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod lint: duplicate-owner and imports", () => {
  const own = (topic: string, imports = "", fn = "f") => `${imports}${owner(topic)}export function ${fn}() {}\n`;
  const run = (files: Record<string, string>) => {
    const repo = makeRepo(files);
    try {
      const r = memod(repo.dir, "lint");
      return { status: r.status, dups: findings(r.stdout).filter((f) => f.rule === "duplicate-owner").map((f) => f.file).sort() };
    } finally {
      repo.cleanup();
    }
  };

  it("post: no duplicate-owner when one owner file imports the other", () => {
    const r = run({
      "src/base.ts": own("x-layer-core", "", "base"),
      "src/wrap.ts": own("x-layer-core", 'import { base } from "./base.ts";\n', "wrap"),
    });
    assert.deepEqual(r, { status: 0, dups: [] });
  });

  it("post: no duplicate-owner when the link is a type-only import, in either direction", () => {
    const r = run({
      "src/base.ts": own("x-layer-core", 'import type { wrap } from "./wrap.ts";\n', "base"),
      "src/wrap.ts": own("x-layer-core", "", "wrap"),
    });
    assert.deepEqual(r, { status: 0, dups: [] });
  });

  it("post: no duplicate-owner when the link crosses folders", () => {
    const r = run({
      "src/base.ts": own("x-layer-core", "", "base"),
      "src/sub/wrap.ts": own("x-layer-core", 'import { base } from "../base.ts";\n', "wrap"),
    });
    assert.deepEqual(r, { status: 0, dups: [] });
  });

  it("post: duplicate-owner still fires when the files are linked only through a third file", () => {
    const r = run({
      "src/a.ts": own("x-layer-core", 'import { mid } from "./mid.ts";\n', "a"),
      "src/mid.ts": `export function mid() {}\nimport { b } from "./b.ts";\n`,
      "src/b.ts": own("x-layer-core", "", "b"),
    });
    assert.deepEqual(r, { status: 1, dups: ["src/a.ts", "src/b.ts"] });
  });

  it("post: an owner is a duplicate of any unlinked owner of its topic, even if linked to another", () => {
    const r = run({
      "src/a.ts": own("x-layer-core", "", "a"),
      "src/b.ts": own("x-layer-core", 'import { a } from "./a.ts";\n', "b"),
      "src/c.ts": own("x-layer-core", "", "c"),
    });
    assert.deepEqual(r, { status: 1, dups: ["src/a.ts", "src/b.ts", "src/c.ts"] });
  });

  it("post: importing a file that owns a different topic does not excuse a duplicate", () => {
    const r = run({
      "src/a.ts": own("x-layer-core", 'import { z } from "./z.ts";\n', "a"),
      "src/z.ts": own("x-layer-other", "", "z"),
      "src/b.ts": own("x-layer-core", "", "b"),
    });
    assert.deepEqual(r, { status: 1, dups: ["src/a.ts", "src/b.ts"] });
  });
});

describe("memod lint: boundary-violation on type-only imports", () => {
  const pureFile = (imports: string) =>
    `/**\n * module: [[x-typed]]\n * boundary: pure\n * imports: ${imports}\n */\nimport type { Thing } from "./types.ts";\n\n${owner("x-typed-use")}export function use(t: Thing) { return t; }\n`;
  const files = (imports: string) => ({
    "src/typed.pure.ts": pureFile(imports),
    "src/types.ts": "export interface Thing { n: number }\n",
  });

  it("post: boundary-violation when a pure file imports an unlisted specifier type-only", () => {
    const repo = makeRepo(files("none"));
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.ok(findings(r.stdout).some((f) => f.rule === "boundary-violation" && f.file === "src/typed.pure.ts"), r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: no boundary-violation when the type-only import is listed", () => {
    const repo = makeRepo(files("./types.ts"));
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.stdout.trim(), "");
      assert.equal(r.status, 0);
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod lint: boundary-violation", () => {
  it("post: boundary-violation when a pure file imports a specifier its header does not list", () => {
    const repo = makeRepo({
      "src/rules.pure.ts":
        `${header("x-rules", "pure", "node:path")}import path from "node:path";\nimport fs from "node:fs";\n\n` +
        `${owner("x-rules-join")}export function join(a: string) { return path.join(a, String(fs)); }\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      const v = findings(r.stdout).filter((f) => f.rule === "boundary-violation");
      assert.equal(v.length, 1);
      assert.equal(v[0]!.file, "src/rules.pure.ts");
      assert.match(v[0]!.message, /node:fs/);
      assert.doesNotMatch(v[0]!.message, /node:path/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: no boundary-violation when every import is listed, or when the file is not pure", () => {
    const repo = makeRepo({
      "src/ok.pure.ts":
        `${header("x-ok", "pure", "node:path, ./other.ts")}import path from "node:path";\nimport { z } from "./other.ts";\n\n` +
        `${owner("x-ok-join")}export function join() { return path.join(String(z)); }\n`,
      "src/other.ts": `${header("x-other", "pure")}${owner("x-other-z")}export const z = 1;\n`,
      "src/shell.ts":
        `${header("x-shell", "io")}import fs from "node:fs";\n\n${owner("x-shell-read")}export function read() { return fs.readFileSync("x"); }\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.stdout.trim(), "");
      assert.equal(r.status, 0);
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod lint: untagged-export", () => {
  let repo: { dir: string; cleanup: () => void };
  let found: ReturnType<typeof findings>;
  const two = "export function two() {}\n";
  before(() => {
    const pure = (m: string, body: string) => `${header(m, "pure")}${body}`;
    const io = (m: string, body: string) => `${header(m, "io")}${body}`;
    const one = (topic: string) => `${owner(topic)}export function one() {}\n`;
    repo = makeRepo({
      "src/changed-untagged.pure.ts": pure("x-cu", one("x-cu-one")),
      "src/changed-tagged.pure.ts": pure("x-ct", one("x-ct-one")),
      "src/changed-private.pure.ts": pure("x-cp", one("x-cp-one")),
      "src/unchanged-untagged.pure.ts": pure("x-uu", `${one("x-uu-one")}${two}`),
      "src/unchanged-io.ts": io("x-ui", `${one("x-ui-one")}${two}`),
      "src/changed-io.ts": io("x-io", one("x-io-one")),
      "src/changed-headerless.ts": one("x-hl-one"),
      "src/changed.test.ts": one("x-t-one"),
      "src/changed.d.ts": one("x-d-one"),
      "dist/changed.ts": one("x-dist-one"),
    });
    // Add an untagged export to some files; leave the others unchanged.
    const add = (name: string, text: string) => write(repo.dir, { [name]: text });
    add("src/changed-untagged.pure.ts", pure("x-cu", `${one("x-cu-one")}${two}`));
    add("src/changed-tagged.pure.ts", pure("x-ct", `${one("x-ct-one")}\n${owner("x-ct-two")}${two}`));
    add("src/changed-private.pure.ts", pure("x-cp", `${one("x-cp-one")}function hidden() {}\n`));
    add("src/changed-io.ts", io("x-io", `${one("x-io-one")}${two}`));
    add("src/changed-headerless.ts", `${one("x-hl-one")}${two}`);
    add("src/changed.test.ts", `${one("x-t-one")}${two}`);
    add("src/changed.d.ts", `${one("x-d-one")}${two}`);
    add("dist/changed.ts", `${one("x-dist-one")}${two}`);
    found = findings(memod(repo.dir, "lint").stdout).filter((f) => f.rule === "untagged-export");
  });
  after(() => repo.cleanup());

  const filesWithFinding = () => found.map((f) => f.file).sort();
  const named = (file: string) => found.filter((f) => f.file === file);

  it("post: untagged-export when an exported symbol in a changed pure file has no owns tag", () => {
    assert.equal(named("src/changed-untagged.pure.ts").length, 1, JSON.stringify(found));
    assert.match(named("src/changed-untagged.pure.ts")[0]!.message, /two/);
  });

  it("post: untagged-export in a changed io file too", () => {
    assert.equal(named("src/changed-io.ts").length, 1, JSON.stringify(found));
    assert.match(named("src/changed-io.ts")[0]!.message, /two/);
  });

  it("post: untagged-export in a changed file with no header at all", () => {
    assert.equal(named("src/changed-headerless.ts").length, 1, JSON.stringify(found));
    assert.match(named("src/changed-headerless.ts")[0]!.message, /two/);
  });

  it("post: no untagged-export for an exported symbol that has an owns tag", () => {
    assert.deepEqual(named("src/changed-tagged.pure.ts"), []);
  });

  it("post: no untagged-export for a non-exported symbol", () => {
    assert.deepEqual(named("src/changed-private.pure.ts"), []);
  });

  it("post: no untagged-export in a file that did not change, pure or io", () => {
    assert.deepEqual(named("src/unchanged-untagged.pure.ts"), []);
    assert.deepEqual(named("src/unchanged-io.ts"), []);
  });

  it("post: no untagged-export in changed files that requiresTags exempts (test, declaration, dist)", () => {
    for (const exempt of ["src/changed.test.ts", "src/changed.d.ts", "dist/changed.ts"])
      assert.deepEqual(named(exempt), [], exempt);
  });

  it("post: untagged-export fires only on the changed, non-exempt files", () => {
    assert.deepEqual(filesWithFinding(), ["src/changed-headerless.ts", "src/changed-io.ts", "src/changed-untagged.pure.ts"]);
  });

  it("post: untagged-export clears once the change is committed (changed is relative to the base)", () => {
    commitAll(repo.dir, "accept");
    assert.deepEqual(findings(memod(repo.dir, "lint").stdout).filter((f) => f.rule === "untagged-export"), []);
    // The base ref decides what counts as changed.
    const against = findings(memod(repo.dir, "lint", "--base", "HEAD~1").stdout).filter((f) => f.rule === "untagged-export");
    assert.deepEqual(against.map((f) => f.file).sort(), ["src/changed-headerless.ts", "src/changed-io.ts", "src/changed-untagged.pure.ts"]);
  });
});

describe("requiresTags", () => {
  const exempt = [
    "src/foo.test.ts",
    "src/foo.test.tsx",
    "src/foo.spec.ts",
    "src/foo.spec.js",
    "test/helper.ts",
    "tests/helper.ts",
    "src/__tests__/helper.ts",
    "e2e/flow.ts",
    "fixtures/sample.ts",
    "src/types.d.ts",
    "global.d.ts",
    "dist/main.js",
    "build/main.js",
    "generated/schema.ts",
  ];
  for (const file of exempt)
    it(`post: false for ${file}`, () => assert.equal(requiresTags(file), false));

  const required = [
    "src/foo.ts",
    "src/view.tsx",
    "src/util.js",
    "main.ts",
    "src/contest.ts",
    "src/latest/a.ts",
    "src/distance.ts",
    "src/build-info.ts",
    "src/testing-helpers.ts",
    "src/specs.ts",
  ];
  for (const file of required)
    it(`post: true for ${file}`, () => assert.equal(requiresTags(file), true));
});

describe("memod lint: indexed extensions", () => {
  const BAD = "/**\n * owns: not-a-topic\n */\n";
  it("post: a .tsx file is indexed", () => {
    const repo = makeRepo({ "src/view.tsx": `${BAD}export function View() { return <div />; }\n` });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.ok(findings(r.stdout).some((f) => f.file === "src/view.tsx" && f.rule === "malformed-tag"), r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a .js file is indexed", () => {
    const repo = makeRepo({ "src/util.js": `${BAD}export function util() {}\n` });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.ok(findings(r.stdout).some((f) => f.file === "src/util.js" && f.rule === "malformed-tag"), r.stdout);
    } finally {
      repo.cleanup();
    }
  });
});

// stale-premise and ordering cannot be reached through the CLI (memod passes no changed premises yet).
const slug = (s: string) => s as TopicSlug;
const ref = (s: string) => s as MemoRef;
function sym(file: string, symbol: string, line: number, tags: Tag[]): SymbolRecord {
  return { id: `${file}#${symbol}`, file, symbol, line, exported: true, tags };
}
function fileRecord(file: string, tags: Tag[]): FileRecord {
  return { file, header: { module: slug("x-mod"), pure: false, allowedImports: [], tags }, imports: [] };
}
function indexOf(parts: Partial<Index>): Index {
  return { files: [], symbols: [], members: [], problems: [], ...parts };
}
const noChanges = new Set<string>();

describe("lint (pure): stale-premise", () => {
  it("post: stale-premise when a symbol cites a ref in changedPremises", () => {
    const result = lint({ checks: {},
      index: indexOf({
        symbols: [
          sym("src/a.ts", "stale", 7, [{ kind: "owns", topic: slug("x-a-stale") }, { kind: "premise", ref: ref("900+2") }]),
          sym("src/a.ts", "fresh", 20, [{ kind: "owns", topic: slug("x-a-fresh") }, { kind: "premise", ref: ref("901+1") }]),
        ],
      }),
      changedPremises: new Set([ref("900+2")]),
      changedFiles: noChanges,
    });
    const stale = result.filter((f) => f.rule === "stale-premise");
    assert.equal(stale.length, 1);
    assert.equal(stale[0]!.file, "src/a.ts");
    assert.equal(stale[0]!.line, 7);
    assert.match(stale[0]!.message, /900\+2/);
  });

  it("post: stale-premise when a file header cites a ref in changedPremises", () => {
    const result = lint({ checks: {},
      index: indexOf({ files: [fileRecord("src/h.ts", [{ kind: "premise", ref: ref("900+2") }])] }),
      changedPremises: new Set([ref("900+2")]),
      changedFiles: noChanges,
    });
    assert.deepEqual(result.filter((f) => f.rule === "stale-premise").map((f) => f.file), ["src/h.ts"]);
  });

  it("post: no stale-premise when changedPremises is empty", () => {
    const result = lint({ checks: {},
      index: indexOf({ symbols: [sym("src/a.ts", "s", 1, [{ kind: "owns", topic: slug("x-a-s") }, { kind: "premise", ref: ref("900+2") }])] }),
      changedPremises: new Set(),
      changedFiles: noChanges,
    });
    assert.deepEqual(result, []);
  });
});

describe("lint (pure): output", () => {
  const problem = (file: string, line: number, rule: Finding["rule"]): Finding => ({ rule, file, line, message: "m" });

  it("post: every problem in the Index is a finding, unchanged", () => {
    const problems = [problem("src/a.ts", 1, "parse-error"), problem("src/b.ts", 2, "malformed-tag")];
    const result = lint({ checks: {}, index: indexOf({ problems }), changedPremises: new Set(), changedFiles: noChanges });
    assert.deepEqual([...result].sort((a, b) => a.file.localeCompare(b.file)), problems);
  });

  it("post: findings are sorted by file, then numeric line, then rule", () => {
    const result = lint({ checks: {},
      index: indexOf({
        problems: [
          problem("src/b.ts", 10, "malformed-tag"),
          problem("src/b.ts", 9, "parse-error"),
          problem("src/a.ts", 20, "parse-error"),
          problem("src/b.ts", 9, "malformed-tag"),
        ],
      }),
      changedPremises: new Set(),
      changedFiles: noChanges,
    });
    assert.deepEqual(
      result.map((f) => `${f.file}:${f.line}:${f.rule}`),
      ["src/a.ts:20:parse-error", "src/b.ts:9:malformed-tag", "src/b.ts:9:parse-error", "src/b.ts:10:malformed-tag"],
    );
  });
});

describe("lint (pure): finding symbol and topic", () => {
  it("post: duplicate-owner findings carry symbol and topic; untagged-export findings carry symbol", () => {
    const a = sym("src/a.ts", "alpha", 4, [{ kind: "owns", topic: slug("x-a-thing") }]);
    const b = sym("src/b.ts", "beta", 6, [{ kind: "owns", topic: slug("x-a-thing") }]);
    const loose = sym("src/c.ts", "loose", 9, []);
    const result = lint({ checks: {},
      index: indexOf({
        files: [
          { file: "src/a.ts", header: undefined, imports: [] },
          { file: "src/b.ts", header: undefined, imports: [] },
          { file: "src/c.ts", header: undefined, imports: [] },
        ],
        symbols: [a, b, loose],
      }),
      changedPremises: new Set(),
      changedFiles: new Set(["src/c.ts"]),
    });
    const dupA = result.find((f) => f.rule === "duplicate-owner" && f.file === "src/a.ts");
    assert.equal(dupA?.symbol, "alpha");
    assert.equal(dupA?.topic, "x-a-thing");
    const dupB = result.find((f) => f.rule === "duplicate-owner" && f.file === "src/b.ts");
    assert.equal(dupB?.symbol, "beta");
    assert.equal(dupB?.topic, "x-a-thing");
    const untagged = result.find((f) => f.rule === "untagged-export");
    assert.equal(untagged?.symbol, "loose");
  });
});
