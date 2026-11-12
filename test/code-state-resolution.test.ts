import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Resolution, resolveFindings } from "../src/stats.pure.ts";
import type { FileRecord, Finding, Index, SymbolRecord, Tag, TopicSlug } from "../src/types.ts";
import { makeRepo, memod, readEvents, write } from "./support.ts";

// Contract: an untagged-export or filler-topic finding resolves by the state of the code, never
// because a lint run skipped the rule. Lint skips both rules on a file equal to the base, so a
// whole-repo run between two `--only` runs must not look like a fix.

const topic = (s: string) => s as TopicSlug;
const owns = (t: string): Tag => ({ kind: "owns", topic: topic(t) });
const header = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;

// ---------- pure: resolveFindings (failure list E5 to E9) ----------

const finding = (rule: Finding["rule"], file: string, symbol: string, topicName?: string): Finding => ({
  rule,
  file,
  line: 1,
  message: "m",
  symbol,
  ...(topicName === undefined ? {} : { topic: topic(topicName) }),
});
const sym = (file: string, name: string, tags: Tag[], over: { exported?: boolean; typeOnly?: boolean } = {}): SymbolRecord => ({
  id: `${file}#${name}`,
  file,
  symbol: name,
  line: 1,
  exported: over.exported ?? true,
  ...(over.typeOnly === undefined ? {} : { typeOnly: over.typeOnly }),
  tags,
});
const file = (name: string, imports: string[] = []): FileRecord => ({
  file: name,
  header: undefined,
  imports: imports.map((specifier, i) => ({ specifier, line: i + 1, typeOnly: false })),
});
const indexOf = (files: FileRecord[], symbols: SymbolRecord[]): Index => ({ files, symbols, members: [], problems: [] });
const outcomes = (rs: readonly Resolution[]) => rs.map((r) => `${r.file}#${r.symbol}:${r.outcome}`).sort();

describe("resolveFindings by the state of the code", () => {
  const untagged = finding("untagged-export", "src/tax.ts", "computeTax");

  it("E5: an untagged-export finding is not resolved while its symbol is still an exported value with no owns tag", () => {
    for (const record of [
      sym("src/tax.ts", "computeTax", []),
      sym("src/tax.ts", "computeTax", [], { typeOnly: false }),
      sym("src/tax.ts", "computeTax", [{ kind: "post", text: "rounds to cents" }]),
    ]) {
      assert.deepEqual(resolveFindings([untagged], [], indexOf([file("src/tax.ts")], [record])), []);
    }
  });

  it("E5: a same-named untagged export in another file does not keep the finding open", () => {
    const index = indexOf([file("src/tax.ts"), file("src/other.ts")], [sym("src/other.ts", "computeTax", [])]);
    assert.deepEqual(outcomes(resolveFindings([untagged], [], index)), ["src/tax.ts#computeTax:removed"]);
  });

  it("E6: an untagged-export finding resolves as fixed when the symbol is no longer exported", () => {
    const index = indexOf([file("src/tax.ts")], [sym("src/tax.ts", "computeTax", [], { exported: false })]);
    assert.deepEqual(outcomes(resolveFindings([untagged], [], index)), ["src/tax.ts#computeTax:fixed"]);
  });

  it("E7: an untagged-export finding resolves as fixed when the symbol is now type-only", () => {
    const index = indexOf([file("src/tax.ts")], [sym("src/tax.ts", "computeTax", [], { typeOnly: true })]);
    assert.deepEqual(outcomes(resolveFindings([untagged], [], index)), ["src/tax.ts#computeTax:fixed"]);
  });

  it("E5/E6/E7: an untagged-export finding still present in current is not resolved, whatever the code says", () => {
    const index = indexOf([file("src/tax.ts")], [sym("src/tax.ts", "computeTax", [], { exported: false })]);
    assert.deepEqual(resolveFindings([untagged], [untagged], index), []);
  });

  describe("filler-topic", () => {
    const filler = finding("filler-topic", "src/chat.ts", "runChat", "x-chat-run-chat");

    it("E8: is not resolved while the symbol still owns that topic, also next to another topic", () => {
      const same = indexOf([file("src/chat.ts")], [sym("src/chat.ts", "runChat", [owns("x-chat-run-chat")])]);
      assert.deepEqual(resolveFindings([filler], [], same), []);
      const both = indexOf([file("src/chat.ts")], [sym("src/chat.ts", "runChat", [owns("x-chat-session"), owns("x-chat-run-chat")])]);
      assert.deepEqual(resolveFindings([filler], [], both), []);
    });

    it("E8: resolves as fixed when the symbol owns a different topic, owns none, or is gone", () => {
      const renamed = indexOf([file("src/chat.ts")], [sym("src/chat.ts", "runChat", [owns("x-chat-session")])]);
      assert.deepEqual(outcomes(resolveFindings([filler], [], renamed)), ["src/chat.ts#runChat:fixed"]);
      const untaggedNow = indexOf([file("src/chat.ts")], [sym("src/chat.ts", "runChat", [])]);
      assert.deepEqual(outcomes(resolveFindings([filler], [], untaggedNow)), ["src/chat.ts#runChat:fixed"]);
      const gone = indexOf([file("src/chat.ts")], []);
      assert.deepEqual(outcomes(resolveFindings([filler], [], gone)), ["src/chat.ts#runChat:fixed"]);
    });
  });

  describe("duplicate-owner is unchanged", () => {
    const dup = finding("duplicate-owner", "src/b.ts", "b", "x-t-one");
    const cases: [string, Index, string][] = [
      ["symbol gone", indexOf([file("src/b.ts")], []), "removed"],
      ["symbol exported with no owns tag", indexOf([file("src/b.ts")], [sym("src/b.ts", "b", [])]), "renamed"],
      ["symbol owns another topic", indexOf([file("src/b.ts")], [sym("src/b.ts", "b", [owns("x-t-two")])]), "renamed"],
      [
        "file imports an owner",
        indexOf([file("src/a.ts"), file("src/b.ts", ["./a.ts"])], [sym("src/a.ts", "a", [owns("x-t-one")]), sym("src/b.ts", "b", [owns("x-t-one")])]),
        "reused",
      ],
      ["symbol still owns the topic", indexOf([file("src/b.ts")], [sym("src/b.ts", "b", [owns("x-t-one")])]), "fixed"],
    ];
    for (const [name, index, outcome] of cases)
      it(`E9: ${name} resolves as ${outcome}`, () => {
        assert.deepEqual(outcomes(resolveFindings([dup], [], index)), [`src/b.ts#b:${outcome}`]);
      });

    it("E9: a duplicate whose topic only repeats the symbol name still resolves when the symbol owns it", () => {
      const fillerLooking = finding("duplicate-owner", "src/chat.ts", "runChat", "x-chat-run-chat");
      const index = indexOf([file("src/chat.ts")], [sym("src/chat.ts", "runChat", [owns("x-chat-run-chat")])]);
      assert.deepEqual(outcomes(resolveFindings([fillerLooking], [], index)), ["src/chat.ts#runChat:fixed"]);
    });
  });
});

// ---------- end to end through the real CLI (failure list E1 to E4) ----------

const statsLine = (dir: string, rule: string): string | undefined => {
  const r = memod(dir, "stats");
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").find((l) => l.startsWith(`${rule}:`));
};
const resolved = (dir: string) => readEvents(dir).flatMap((e) => e.resolved);
const lint = (dir: string, ...args: string[]) => memod(dir, "lint", ...args);

const UNTAGGED = { "src/b.ts": "export function computeTax() {}\n", "src/a.ts": `${header("x-pay-other")}export function other() {}\n` };
const FILLER = { "src/chat.ts": `${header("x-chat-run-chat")}export function runChat() {}\n`, "src/a.ts": `${header("x-pay-other")}export function other() {}\n` };

describe("memod lint then stats on committed code with no edits", () => {
  it("E1: --only, whole-repo, --only, whole-repo on a committed untagged export logs no resolution", () => {
    const repo = makeRepo(UNTAGGED);
    try {
      assert.equal(lint(repo.dir, "--only", "src/b.ts").status, 1, "the --only run must raise the finding");
      assert.equal(lint(repo.dir).status, 0);
      assert.equal(lint(repo.dir, "--only", "src/b.ts").status, 1);
      assert.equal(lint(repo.dir).status, 0);
      assert.deepEqual(resolved(repo.dir), []);
      assert.equal(statsLine(repo.dir, "untagged-export"), "untagged-export: raised 1");
    } finally {
      repo.cleanup();
    }
  });

  it("E2: the same trace on a committed filler topic logs no resolution", () => {
    const repo = makeRepo(FILLER);
    try {
      assert.equal(lint(repo.dir, "--only", "src/chat.ts").status, 1, "the --only run must raise the finding");
      assert.equal(lint(repo.dir).status, 0);
      assert.equal(lint(repo.dir, "--only", "src/chat.ts").status, 1);
      assert.equal(lint(repo.dir).status, 0);
      assert.deepEqual(resolved(repo.dir), []);
      assert.equal(statsLine(repo.dir, "filler-topic"), "filler-topic: raised 1");
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod lint then stats when the code is fixed after such a trace", () => {
  const tagB = { "src/b.ts": `${header("x-pay-compute")}export function computeTax() {}\n` };
  const renameChat = { "src/chat.ts": `${header("x-chat-session")}export function runChat() {}\n` };

  it("E3: a fix after the whole four-run trace counts exactly one tagged over the next runs", () => {
    const repo = makeRepo(UNTAGGED);
    try {
      lint(repo.dir, "--only", "src/b.ts");
      lint(repo.dir);
      lint(repo.dir, "--only", "src/b.ts");
      lint(repo.dir);
      write(repo.dir, tagB);
      lint(repo.dir, "--only", "src/b.ts");
      lint(repo.dir);
      lint(repo.dir);
      assert.deepEqual(resolved(repo.dir).map((r) => `${r.file}:${r.outcome}`), ["src/b.ts:tagged"]);
      assert.equal(statsLine(repo.dir, "untagged-export"), "untagged-export: raised 1, resolved tagged 1");
    } finally {
      repo.cleanup();
    }
  });

  it("E3: a fix right after an --only run that raised the finding counts exactly one tagged over the next runs", () => {
    const repo = makeRepo(UNTAGGED);
    try {
      lint(repo.dir, "--only", "src/b.ts");
      lint(repo.dir);
      lint(repo.dir, "--only", "src/b.ts");
      write(repo.dir, tagB);
      lint(repo.dir, "--only", "src/b.ts");
      lint(repo.dir);
      lint(repo.dir);
      assert.deepEqual(resolved(repo.dir).map((r) => `${r.file}:${r.outcome}`), ["src/b.ts:tagged"]);
      assert.equal(statsLine(repo.dir, "untagged-export"), "untagged-export: raised 1, resolved tagged 1");
    } finally {
      repo.cleanup();
    }
  });

  it("E4: renaming the filler topic after the whole four-run trace counts exactly one fixed", () => {
    const repo = makeRepo(FILLER);
    try {
      lint(repo.dir, "--only", "src/chat.ts");
      lint(repo.dir);
      lint(repo.dir, "--only", "src/chat.ts");
      lint(repo.dir);
      write(repo.dir, renameChat);
      lint(repo.dir, "--only", "src/chat.ts");
      lint(repo.dir);
      lint(repo.dir);
      assert.deepEqual(resolved(repo.dir).map((r) => `${r.file}:${r.outcome}`), ["src/chat.ts:fixed"]);
      assert.equal(statsLine(repo.dir, "filler-topic"), "filler-topic: raised 1, resolved fixed 1");
    } finally {
      repo.cleanup();
    }
  });

  it("E4: renaming the filler topic right after an --only run that raised it counts exactly one fixed", () => {
    const repo = makeRepo(FILLER);
    try {
      lint(repo.dir, "--only", "src/chat.ts");
      lint(repo.dir);
      lint(repo.dir, "--only", "src/chat.ts");
      write(repo.dir, renameChat);
      lint(repo.dir, "--only", "src/chat.ts");
      lint(repo.dir);
      lint(repo.dir);
      assert.deepEqual(resolved(repo.dir).map((r) => `${r.file}:${r.outcome}`), ["src/chat.ts:fixed"]);
      assert.equal(statsLine(repo.dir, "filler-topic"), "filler-topic: raised 1, resolved fixed 1");
    } finally {
      repo.cleanup();
    }
  });
});
