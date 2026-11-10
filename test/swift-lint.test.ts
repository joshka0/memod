import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { importLinked } from "../src/imports.pure.ts";
import { requiresTags } from "../src/lint.pure.ts";
import { findings, git, makeRepo, memod, write } from "./support.ts";
import { edit, manifestJson, manifestOf, MANIFEST } from "./verified-support.ts";
import { indexOf, lintFiles } from "./swift-support.ts";

const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");
const importsOf = (source: string) => extractSwiftRecords("Sources/App/Main.swift", source).file.imports.map((i) => [i.specifier, i.line]);

describe("S24-S25: Swift imports", () => {
  it("S24: import, @testable import and a kind-qualified import give the module name at their line", () => {
    assert.deepEqual(importsOf("import Foundation\n@testable import App\nimport struct Foundation.Date\n"), [["Foundation", 1], ["App", 2], ["Foundation", 3]]);
  });

  it("S24: an import inside #if counts", () => {
    assert.deepEqual(importsOf("#if canImport(UIKit)\nimport UIKit\n#endif\n"), [["UIKit", 2]]);
  });

  it("S24: an import with an access level (Swift 6) names its module", () => {
    assert.deepEqual(importsOf("public import Foundation\ninternal import Dispatch\n"), [["Foundation", 1], ["Dispatch", 2]]);
  });

  it("S24: imports never link two files, also when the module has the name of the other file", () => {
    const index = indexOf({
      "Sources/Store.swift": "public func put() {}\n",
      "Sources/Api.swift": "import Store\nimport Foundation\n@testable import Store\npublic func call() {}\n",
    });
    assert.equal(importLinked(index, "Sources/Api.swift", "Sources/Store.swift"), false);
    assert.equal(importLinked(index, "Sources/Store.swift", "Sources/Api.swift"), false);
  });

  it("S25: import text in strings, comments and doc comments is not an import", () => {
    const source = [
      "// import Commented",
      "/// uses import Doc",
      "/* import Block */",
      'let s = "import InString"',
      'let m = """',
      "import InMulti",
      '"""',
      'let r = #"import InRaw"#',
      "import Real",
      "",
    ].join("\n");
    assert.deepEqual(importsOf(source), [["Real", 9]]);
  });
});

describe("S26-S27: boundaries and owners across Swift files", () => {
  const pure = (imports: string, boundary = "pure") =>
    `/// module: [[x-store-rules]]\n/// boundary: ${boundary}\n/// imports: ${imports}\n\nimport Foundation\nimport UIKit\n@testable import App\n`;
  const violations = (source: string) => lintFiles({ "Sources/Rules.swift": source }).filter((f) => f.rule === "boundary-violation").map((f) => f.line);

  it("S26: a pure file gets boundary-violation at the line of each import its header does not list", () => {
    assert.deepEqual(violations(pure("Foundation")), [6, 7]);
    assert.deepEqual(violations(pure("none")), [5, 6, 7]);
  });

  it("S26: no boundary-violation when the header lists every import, or the file is not pure", () => {
    assert.deepEqual(violations(pure("Foundation, UIKit, App")), []);
    assert.deepEqual(violations(pure("none", "io")), []);
  });

  it("S27: known limit: two .swift files that own one topic are duplicate owners, also when one imports the other's module", () => {
    const owner = (topic: string) => `/// owns: [[${topic}]]\npublic func issue() {}\n`;
    const f = lintFiles({ "Sources/A.swift": `import B\n${owner("x-session-token")}`, "Sources/B.swift": owner("x-session-token") }).filter((x) => x.rule === "duplicate-owner");
    assert.deepEqual(f.map((x) => x.file).sort(), ["Sources/A.swift", "Sources/B.swift"]);
  });

  it("S27: owners of different topics in two .swift files are not duplicates", () => {
    const f = lintFiles({ "Sources/A.swift": "/// owns: [[x-session-token]]\npublic func issue() {}\n", "Sources/B.swift": "/// owns: [[x-session-cache]]\npublic func issue() {}\n" });
    assert.deepEqual(f.filter((x) => x.rule === "duplicate-owner"), []);
  });
});

describe("S30-S31: which Swift files need tags", () => {
  const untagged = (file: string, source: string) => lintFiles({ [file]: source }).filter((f) => f.rule === "untagged-export").map((f) => f.line);

  it("S30: an untagged top-level func with no modifier is reported; a private func, a fileprivate let and a protocol are not", () => {
    assert.deepEqual(untagged("Sources/Cache.swift", "func plain() {}\nprivate func hidden() {}\nprotocol Sink {}\nfileprivate let secret = 1\n"), [1]);
  });

  it("S30: a tagged func is not reported", () => {
    assert.deepEqual(untagged("Sources/Cache.swift", "/// owns: [[x-cache-eviction-policy]]\n@MainActor\nfunc plain() {}\n"), []);
  });

  const exempt = ["Tests/AppTests/StoreTests.swift", "Packages/Core/Tests/CoreTests/Helpers.swift", "Sources/CacheTests.swift", "Sources/CacheTest.swift"];
  for (const file of exempt)
    it(`S31: ${file} needs no tags`, () => {
      assert.equal(requiresTags(file), false);
      assert.deepEqual(untagged(file, "func helper() {}\n"), []);
    });

  for (const file of ["Sources/Cache.swift", "Sources/TestSupport.swift", "Sources/Contests.swift", "Sources/App/Testing/Fixtures.swift"])
    it(`S31: ${file} needs tags`, () => {
      assert.equal(requiresTags(file), true);
      assert.deepEqual(untagged(file, "func helper() {}\n"), [1]);
    });
});

describe("S28-S29: memod lint indexes .swift files", () => {
  const repo = makeRepo({ "Sources/App/Tracked.swift": "let a = 1\n\n/// owns: nope\npublic func f() {}\n" });
  write(repo.dir, {
    "Sources/Deep/Untracked.swift": "/// Prose.\n/// boundary: maybe\npublic func g() {}\n",
    "Sources/Session.swift": "/// owns: [[x-session-token]]\npublic func issue() {}\n",
    "src/session.ts": "/**\n * owns: [[x-session-token]]\n */\nexport function issue() {}\n",
    "Sources/Untagged.swift": "func plain() {}\nprivate func hidden() {}\nprotocol Sink {}\n",
    "Sources/Cache.swift": "func helper() {}\n",
    "Sources/CacheTests.swift": "func helper() {}\n",
    "Tests/AppTests/StoreTests.swift": "func helper() {}\n",
    "Sources/Broken.swift": "func f() {\n  if x {\n",
    "Sources/Quote.swift": 'let s = "abc\n',
    "Sources/Empty.swift": "",
  });
  const r = memod(repo.dir, "lint");
  const all = findings(r.stdout);
  const of = (file: string) => all.filter((f) => f.file === file).map((f) => [f.rule, f.line]);
  after(() => repo.cleanup());

  it("S28: tracked and untracked .swift files are indexed, and a finding prints as file:line  rule  message", () => {
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(of("Sources/App/Tracked.swift"), [["malformed-tag", 3]]);
    assert.deepEqual(of("Sources/Deep/Untracked.swift"), [["malformed-tag", 2], ["untagged-export", 3]]);
    assert.match(r.stdout, /^Sources\/Deep\/Untracked\.swift:2 {2}malformed-tag {2}\S/m);
  });

  it("S29: a .swift file and a .ts file that own one topic are duplicate owners on both", () => {
    const dups = all.filter((f) => f.rule === "duplicate-owner").map((f) => f.file).sort();
    assert.deepEqual(dups, ["Sources/Session.swift", "src/session.ts"]);
  });

  it("S30: an untagged top-level func is reported through the CLI; a private func and a protocol are not", () => {
    assert.deepEqual(of("Sources/Untagged.swift"), [["untagged-export", 1]]);
  });

  it("S31: through the CLI, Tests/ and *Tests.swift files need no tags, and a plain file does", () => {
    assert.deepEqual(of("Sources/Cache.swift"), [["untagged-export", 1]]);
    assert.deepEqual([of("Sources/CacheTests.swift"), of("Tests/AppTests/StoreTests.swift")], [[], []]);
  });

  it("S32: malformed Swift files do not make lint print on stderr", () => {
    assert.equal(r.stderr, "");
  });
});

describe("S33: hooks", () => {
  const BROKEN = "/// owns: not-a-topic\npublic func f() {}\n";
  const CLEAN = "/// owns: [[zz-hooktest-swift-clean]]\npublic func f() {}\n";

  it("S33: the edit hook advises on an edited .swift file with findings, and exits 0", () => {
    const project = makeRepo({});
    try {
      const file = path.join(project.dir, "Sources", "Broken.swift");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, BROKEN);
      const r = spawnSync("node", [MAIN, "hook", "claude"], {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: project.dir },
        cwd: os.tmpdir(),
      });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
      assert.match(out.hookSpecificOutput.additionalContext, /Broken\.swift:1 {2}malformed-tag/);
    } finally {
      project.cleanup();
    }
  });

  const preCommit = (dir: string) => spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: dir, encoding: "utf8" });

  it("S33: pre-commit blocks a commit when a staged .swift file has a finding, and says which", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { "Sources/Broken.swift": BROKEN });
      git(repo.dir, "add", "Sources/Broken.swift");
      const r = preCommit(repo.dir);
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /Sources\/Broken\.swift:1 {2}malformed-tag/);
    } finally {
      repo.cleanup();
    }
  });

  it("S33: pre-commit passes when the staged .swift files are clean, and ignores a broken one that is not staged", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { "Sources/Broken.swift": BROKEN, "Sources/Clean.swift": CLEAN });
      git(repo.dir, "add", "Sources/Clean.swift");
      const r = preCommit(repo.dir);
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });
});

describe("S34: memod verify on a Swift declaration", () => {
  const LEDGER = "Sources/Ledger.swift";
  const LEDGER_SWIFT =
    "/// owns: [[x-books-net-position]]\n/// verified: ledger-proof\npublic func balance(deposits: [Int], fees: [Int]) -> Int {\n    return deposits.reduce(0, +) - fees.reduce(0, +)\n}\n";

  it("S34: verify records the tagged declaration, and an edit of its body then gives stale-verification at the keyword line", () => {
    const repo = makeRepo({ [LEDGER]: LEDGER_SWIFT, [MANIFEST]: manifestOf("true") });
    try {
      const v = memod(repo.dir, "verify", "ledger-proof");
      assert.equal(v.status, 0, v.stderr);
      const covered = manifestJson(repo.dir)["ledger-proof"]!.covered;
      assert.deepEqual(Object.keys(covered), [`${LEDGER}#balance`]);
      assert.match(covered[`${LEDGER}#balance`]!, /^[0-9a-f]{16}$/);

      git(repo.dir, "add", "-A");
      git(repo.dir, "commit", "-q", "-m", "verified");
      const clean = memod(repo.dir, "lint");
      assert.equal(clean.status, 0, clean.stdout + clean.stderr);

      edit(repo.dir, LEDGER, "deposits.reduce(0, +)", "deposits.reduce(1, +)");
      const stale = memod(repo.dir, "lint");
      assert.equal(stale.status, 1, stale.stderr);
      assert.deepEqual(findings(stale.stdout).map((f) => [f.rule, f.file, f.line]), [["stale-verification", LEDGER, 3]]);
    } finally {
      repo.cleanup();
    }
  });
});
