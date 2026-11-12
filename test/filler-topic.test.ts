import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isFillerTopic, lint } from "../src/lint.pure.ts";
import { extractRecords } from "../src/extract.pure.ts";
import { commitAll, findings, makeRepo, memod, readEvents, write } from "./support.ts";

describe("isFillerTopic: topics that only repeat the symbol", () => {
  const filler: [string, string, string][] = [
    ["src/chat.ts", "runChat", "x-chat-run-chat"],
    ["src/client.ts", "AssistantError", "x-client-assistant-error"],
    ["src/style.ts", "style", "x-panel-style-style"],
    ["src/cards.ts", "MAX_CARDS", "x-max-cards"],
    ["src/cards.ts", "MAX_CARDS", "x-cards-max-cards"],
    ["src/chat.ts", "run_chat", "x-chat-run-chat"],
    ["src/chat.ts", "run_chat", "x-run-chat"],
    ["src/chat.ts", "RUN_CHAT", "x-run-chat"],
    ["src/chat.ts", "runChat", "x-run-chat"],
  ];
  for (const [file, symbol, topic] of filler)
    it(`post: ${symbol} in ${file} owning ${topic} is filler`, () => assert.equal(isFillerTopic(file, symbol, topic), true));

  const concept: [string, string, string][] = [
    ["src/slug.ts", "slug", "x-slug"],
    ["src/slug.ts", "slug", "x-url-slug"],
    ["src/redirect-plan.pure.ts", "redirectKey", "x-redirect-plan"],
    ["src/cards.ts", "MAX_CARDS", "x-card-limit"],
    ["src/retry.ts", "retryDelay", "x-retry-backoff"],
    ["src/chat.ts", "runChat", "x-chat-run-chat-service"],
    ["src/chat.ts", "runChat", "x-run-chat-flow"],
    ["src/chat.ts", "runChat", "x-chat-run-loop"],
    ["src/chat.ts", "runChat", "x-chat-chat"],
    ["src/chat.ts", "run_chat", "x-chat-run-flow"],
  ];
  for (const [file, symbol, topic] of concept)
    it(`post: ${symbol} in ${file} owning ${topic} is not filler`, () => assert.equal(isFillerTopic(file, symbol, topic), false));
});

const owner = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;
const run = (topic: string) => `${owner(topic)}export function runChat() {}\n`;

describe("lint: filler-topic rule", () => {
  it("post: raises filler-topic with symbol and topic, once per symbol and topic, even for a repeated tag", () => {
    const files = { "src/chat.ts": `/**\n * owns: [[x-chat-run-chat]]\n * owns: [[x-chat-run-chat]]\n */\nexport function runChat() {}\n` };
    const index = {
      files: [extractRecords("src/chat.ts", files["src/chat.ts"]).file],
      symbols: [...extractRecords("src/chat.ts", files["src/chat.ts"]).symbols],
      members: [], problems: [],
    };
    const out = lint({ checks: {}, index: index as never, changedPremises: new Set(), changedFiles: new Set(["src/chat.ts"]) }).filter((f) => f.rule === "filler-topic");
    assert.equal(out.length, 1);
    assert.equal(out[0]!.symbol, "runChat");
    assert.equal(out[0]!.topic, "x-chat-run-chat");
  });

  it("post: two filler topics on one symbol give two findings", () => {
    const src = `/**\n * owns: [[x-chat-run-chat]]\n * owns: [[x-other-run-chat]]\n */\nexport function runChat() {}\n`;
    const r = extractRecords("src/chat.ts", src);
    const out = lint({ checks: {}, index: { files: [r.file], symbols: [...r.symbols], members: [], problems: [] } as never, changedPremises: new Set(), changedFiles: new Set(["src/chat.ts"]) }).filter((f) => f.rule === "filler-topic");
    assert.deepEqual(out.map((f) => f.topic).sort(), ["x-chat-run-chat", "x-other-run-chat"]);
  });

  it("post: only changed files that requiresTags accepts are checked", () => {
    const repo = makeRepo({
      "src/changed.ts": run("x-ok-concept"),
      "src/unchanged.ts": run("x-unchanged-run-chat"),
      "src/changed.test.ts": run("x-changed-run-chat"),
      "src/changed.d.ts": run("x-changed-d-run-chat"),
      "dist/out.ts": run("x-out-run-chat"),
    });
    try {
      write(repo.dir, {
        "src/changed.ts": run("x-changed-run-chat"),
        "src/changed.test.ts": `${run("x-changed-run-chat")}\n`,
        "src/changed.d.ts": `${run("x-changed-d-run-chat")}\n`,
        "dist/out.ts": `${run("x-out-run-chat")}\n`,
      });
      const r = memod(repo.dir, "lint");
      const f = findings(r.stdout).filter((x) => x.rule === "filler-topic");
      assert.deepEqual(f.map((x) => x.file), ["src/changed.ts"], r.stdout);
      assert.match(f[0]!.message, /runChat/);
      assert.match(f[0]!.message, /x-changed-run-chat/);
      assert.equal(r.status, 1);
    } finally {
      repo.cleanup();
    }
  });
});

describe("filler topics in the event log", () => {
  it("post: coverage counts a symbol whose only owns topic is filler as untagged", () => {
    const repo = makeRepo({
      "src/chat.ts": run("x-chat-run-chat"),
      "src/good.ts": `${owner("x-good-concept")}export function good() {}\n`,
      "src/mixed.ts": `/**\n * owns: [[x-mixed-run-mixed]]\n * owns: [[x-real-concept]]\n */\nexport function runMixed() {}\n`,
    });
    try {
      memod(repo.dir, "lint");
      const e = readEvents(repo.dir).at(-1)!;
      assert.equal(e.exports, 3);
      assert.equal(e.tagged, 2, "chat.ts has only a filler topic; good and mixed have a concept topic");
      assert.match(memod(repo.dir, "stats").stdout, /67%|66%/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a filler-topic finding fixed by renaming the topic is logged resolved with outcome fixed", () => {
    const repo = makeRepo({ "src/chat.ts": run("x-chat-run-chat") });
    try {
      write(repo.dir, { "src/chat.ts": `${run("x-chat-run-chat")}\n` });
      const first = memod(repo.dir, "lint");
      assert.ok(findings(first.stdout).some((f) => f.rule === "filler-topic"), first.stdout);
      write(repo.dir, { "src/chat.ts": run("x-chat-session-loop") });
      const second = memod(repo.dir, "lint");
      assert.ok(!findings(second.stdout).some((f) => f.rule === "filler-topic"), second.stdout);
      const resolved = readEvents(repo.dir).at(-1)!.resolved.filter((r) => r.rule === "filler-topic");
      assert.equal(resolved.length, 1, JSON.stringify(readEvents(repo.dir).at(-1)));
      assert.equal(resolved[0]!.outcome, "fixed");
      assert.equal(resolved[0]!.symbol, "runChat");
      assert.equal(resolved[0]!.topic, "x-chat-run-chat");
    } finally {
      repo.cleanup();
    }
  });
});
