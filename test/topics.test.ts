import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { findings, git, makeRepo, memod, readEvents, write } from "./support.ts";

const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");

const owns = (...topics: string[]) => `/**\n${topics.map((t) => ` * owns: [[${t}]]\n`).join("")} */\n`;
const STEPS = /How to name a topic/;
const STEPS_COMMAND = /memod topics/;

/** Throwaway repos made by this file. Every run happens in one, so memod's own event log is never touched. */
const repos: { dir: string; cleanup: () => void }[] = [];
function repoWith(files: Record<string, string>) {
  const repo = makeRepo(files);
  repos.push(repo);
  return repo;
}
after(() => repos.forEach((r) => r.cleanup()));

function claudeHook(dir: string, file: string) {
  const r = spawnSync("node", [MAIN, "hook", "claude"], {
    input: JSON.stringify({ tool_input: { file_path: path.join(dir, file) } }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    cwd: os.tmpdir(),
  });
  const additionalContext: string = r.stdout === "" ? "" : JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, additionalContext };
}

function preCommitHook(dir: string, ...stage: string[]) {
  git(dir, "add", ...stage);
  const r = spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Each source below produces exactly the findings its name says (checked in the tests that use it).
const UNTAGGED = `${owns("x-pricing-discount")}export function discount() {}\nexport function surcharge() {}\n`;
const FILLER = `${owns("x-chat-run-chat")}export function runChat() {}\n`;
const MALFORMED = `${owns("x-ledger-balance")}export function balance() {}\n/**\n * owns: not-a-topic\n */\nfunction hidden() {}\n`;
const DUP_A = `${owns("x-session-token")}export function issue() {}\n`;
const DUP_B = `${owns("x-session-token")}export function revoke() {}\n`;

describe("memod topics", () => {
  // Line numbers follow from the layout: a doc comment of N tags spans N+2 lines, the export follows it.
  const files = {
    "src/a.ts": [
      `${owns("x-alpha-thing")}export function first() {}`, // first: line 4
      "export function untaggedInA() {}", // line 5: no owns tag, must not be listed
      `${owns("x-zeta-thing")}export function fourth() {}`, // fourth: line 9
      "",
    ].join("\n"),
    "src/b.ts": [
      `${owns("x-zeta-thing", "x-alpha-thing")}export function both() {}`, // both: line 5
      "export function untaggedInB() {}", // line 6
      `${owns("x-alpha-thing")}export function second() {}`, // second: line 10, after a 1-digit line 5 in the same file
      "",
    ].join("\n"),
    "src/z.ts": `${owns("x-beta-thing")}export function third() {}\n`, // third: line 4
  };
  const expected = [
    "x-alpha-thing  src/a.ts:4  first",
    "x-alpha-thing  src/b.ts:5  both",
    "x-alpha-thing  src/b.ts:10  second",
    "x-beta-thing  src/z.ts:4  third",
    "x-zeta-thing  src/a.ts:9  fourth",
    "x-zeta-thing  src/b.ts:5  both",
  ];

  it("post: prints one line per owns tag, as topic, file:line and symbol, sorted by topic then file then line, and exits 0", () => {
    const repo = repoWith(files);
    const r = memod(repo.dir, "topics");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter((l) => l !== ""), expected);
  });

  it("post: lists a topic once per owner when two symbols or two files own it, and a symbol with two tags twice", () => {
    const repo = repoWith(files);
    const lines = memod(repo.dir, "topics").stdout.split("\n");
    assert.equal(lines.filter((l) => l.startsWith("x-alpha-thing  ")).length, 3);
    assert.equal(lines.filter((l) => /  both$/.test(l)).length, 2);
    assert.equal(lines.filter((l) => /untagged/.test(l)).length, 0);
  });

  it("post: prints nothing and exits 0 in a repo with no owns tag", () => {
    const repo = repoWith({ "src/plain.ts": "export function plain() {}\n", "README.md": "# plain\n" });
    const r = memod(repo.dir, "topics");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });

  it("post: appends no event to the lint event log", () => {
    const repo = repoWith(files);
    assert.equal(memod(repo.dir, "lint").status, 1, "the fixture has duplicate owners, so lint logs one event");
    const before = readEvents(repo.dir).length;
    assert.equal(before, 1);
    assert.equal(memod(repo.dir, "topics").status, 0);
    assert.equal(readEvents(repo.dir).length, before);
  });

  it("post: an extra argument prints usage and exits 2, with no topic lines", () => {
    const repo = repoWith(files);
    const r = memod(repo.dir, "topics", "extra-arg");
    assert.equal(r.status, 2);
    assert.match(`${r.stdout}${r.stderr}`, /usage/i);
    assert.doesNotMatch(r.stdout, /x-alpha-thing/);
  });

  it("post: the usage text of an unknown command lists memod topics", () => {
    const repo = repoWith({});
    const r = memod(repo.dir, "frobnicate");
    assert.equal(r.status, 2);
    assert.match(`${r.stdout}${r.stderr}`, STEPS_COMMAND);
  });
});

describe("memod hook claude: steps to choose a topic", () => {
  it("post: an untagged-export finding adds the steps after the findings, naming memod topics; exit 0", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/pricing.ts": UNTAGGED });
    const r = claudeHook(repo.dir, "src/pricing.ts");
    assert.equal(r.status, 0, r.stderr);
    const ctx = r.additionalContext;
    assert.match(ctx, /untagged-export/);
    assert.match(ctx, STEPS);
    assert.match(ctx, STEPS_COMMAND);
    assert.ok(ctx.indexOf("untagged-export") < ctx.search(STEPS), "the steps come after the findings");
  });

  it("post: a filler-topic finding adds the steps too", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/chat.ts": FILLER });
    const r = claudeHook(repo.dir, "src/chat.ts");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.additionalContext, /filler-topic/);
    assert.match(r.additionalContext, STEPS);
    assert.match(r.additionalContext, STEPS_COMMAND);
  });

  it("post: a malformed-tag finding alone adds no steps", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/bad.ts": MALFORMED });
    const r = claudeHook(repo.dir, "src/bad.ts");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.additionalContext, /malformed-tag/);
    assert.doesNotMatch(r.additionalContext, /untagged-export|filler-topic/);
    assert.doesNotMatch(r.additionalContext, STEPS);
    assert.doesNotMatch(r.additionalContext, STEPS_COMMAND);
  });

  it("post: a duplicate-owner finding on fully tagged exports adds no steps", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/a.ts": DUP_A, "src/b.ts": DUP_B });
    const r = claudeHook(repo.dir, "src/a.ts");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.additionalContext, /duplicate-owner/);
    assert.doesNotMatch(r.additionalContext, /untagged-export|filler-topic/);
    assert.doesNotMatch(r.additionalContext, STEPS);
    assert.doesNotMatch(r.additionalContext, STEPS_COMMAND);
  });
});

describe("memod hook pre-commit: steps to choose a topic", () => {
  it("post: a staged untagged export puts the steps on stderr only, and exits 1", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/pricing.ts": UNTAGGED });
    const r = preCommitHook(repo.dir, "src/pricing.ts");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /untagged-export/);
    assert.match(r.stderr, STEPS);
    assert.match(r.stderr, STEPS_COMMAND);
    assert.doesNotMatch(r.stdout, STEPS);
    assert.doesNotMatch(r.stdout, STEPS_COMMAND);
  });

  it("post: a staged filler topic puts the steps on stderr, and exits 1", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/chat.ts": FILLER });
    const r = preCommitHook(repo.dir, "src/chat.ts");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /filler-topic/);
    assert.match(r.stderr, STEPS);
  });

  it("post: a malformed-tag finding alone leaves the steps out of stdout and stderr, and exits 1", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/bad.ts": MALFORMED });
    const r = preCommitHook(repo.dir, "src/bad.ts");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /malformed-tag/);
    assert.doesNotMatch(r.stdout, /untagged-export|filler-topic/);
    for (const text of [r.stdout, r.stderr]) {
      assert.doesNotMatch(text, STEPS);
      assert.doesNotMatch(text, STEPS_COMMAND);
    }
  });

  it("post: a duplicate-owner finding on fully tagged exports leaves the steps out, and exits 1", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/a.ts": DUP_A, "src/b.ts": DUP_B });
    const r = preCommitHook(repo.dir, "src/a.ts", "src/b.ts");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /duplicate-owner/);
    assert.doesNotMatch(r.stdout, /untagged-export|filler-topic/);
    for (const text of [r.stdout, r.stderr]) {
      assert.doesNotMatch(text, STEPS);
      assert.doesNotMatch(text, STEPS_COMMAND);
    }
  });
});

describe("memod lint: never holds the steps to choose a topic", () => {
  it("post: an untagged-export finding prints no steps on stdout or stderr", () => {
    const repo = repoWith({});
    write(repo.dir, { "src/pricing.ts": UNTAGGED, "src/chat.ts": FILLER });
    const r = memod(repo.dir, "lint");
    assert.equal(r.status, 1);
    const rules = findings(r.stdout).map((f) => f.rule);
    assert.ok(rules.includes("untagged-export") && rules.includes("filler-topic"), r.stdout);
    for (const text of [r.stdout, r.stderr]) {
      assert.doesNotMatch(text, STEPS);
      assert.doesNotMatch(text, STEPS_COMMAND);
    }
  });
});
