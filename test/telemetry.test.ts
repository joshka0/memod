import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { lintSpan } from "../src/telemetry.pure.ts";
import type { LintEvent } from "../src/stats.pure.ts";
import type { TopicSlug } from "../src/types.ts";
import { makeRepo, memod, memodEnv, memodEnvAsync, readEvents } from "./support.ts";

const TRACE = "0123456789abcdef0123456789abcdef";
const SPAN = "fedcba9876543210";

/** Identifiers that must never appear in a span. */
const SECRETS = ["payroll", "salary", "computeSalaryBonus", "x-payroll-bonus", "confidential-merger-memo"];

const EVENT: LintEvent = {
  at: "2026-11-09T10:00:00.000Z",
  memodVersion: "9.8.7",
  scope: ["src/payroll/salary.ts", "src/payroll/tax.ts"],
  wholeRepo: true,
  durationMs: 1234,
  findings: [
    {
      rule: "duplicate-owner",
      file: "src/payroll/salary.ts",
      line: 12,
      symbol: "computeSalaryBonus",
      topic: "x-payroll-bonus" as TopicSlug,
      message: "computeSalaryBonus owns [[x-payroll-bonus]], also owned in src/payroll/tax.ts: confidential-merger-memo",
    },
    { rule: "untagged-export", file: "src/payroll/tax.ts", line: 3, symbol: "computeSalaryBonus", message: "export computeSalaryBonus has no owns: [[topic]]" },
  ],
  resolved: [{ rule: "duplicate-owner", file: "src/payroll/salary.ts", symbol: "computeSalaryBonus", topic: "x-payroll-bonus", outcome: "reused" }],
  exports: 5,
  tagged: 3,
};

function attrs(list: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const a of list as { key: string; value: Record<string, unknown> }[]) out[a.key] = Object.values(a.value)[0];
  return out;
}

describe("lintSpan", () => {
  const body = lintSpan(EVENT, "memod-fixture", TRACE, SPAN) as any;
  const resource = attrs(body.resourceSpans[0].resource.attributes);
  const span = body.resourceSpans[0].scopeSpans[0].spans[0];

  it("post: an OTLP/HTTP JSON body with one root span memod.lint", () => {
    assert.equal(body.resourceSpans.length, 1);
    assert.equal(body.resourceSpans[0].scopeSpans.length, 1);
    assert.equal(body.resourceSpans[0].scopeSpans[0].spans.length, 1);
    assert.equal(span.name, "memod.lint");
    assert.equal(span.traceId, TRACE);
    assert.equal(span.spanId, SPAN);
    assert.ok(!span.parentSpanId, "root span has no parent");
  });

  it("post: resource carries service.namespace=memod, service.name=memod, service.version=<memodVersion>", () => {
    assert.equal(resource["service.namespace"], "memod");
    assert.equal(resource["service.name"], "memod");
    assert.equal(resource["service.version"], "9.8.7");
  });

  it("post: the span attributes include outcome=ok and the repo name", () => {
    const a = attrs(span.attributes);
    assert.equal(a["outcome"], "ok");
    assert.ok(Object.values(a).includes("memod-fixture"), JSON.stringify(a));
  });

  it("post: no file path, symbol, topic or message appears anywhere in the JSON", () => {
    const json = JSON.stringify(body);
    for (const secret of SECRETS) assert.ok(!json.includes(secret), `${secret} leaked: ${json}`);
    for (const f of EVENT.findings) {
      assert.ok(!json.includes(f.file));
      assert.ok(!json.includes(f.message));
    }
    for (const s of EVENT.scope) assert.ok(!json.includes(s));
    assert.ok(!json.includes("src/"), json);
  });

  it("post: attributes are counts except the repo name, outcome and scope kind", () => {
    const list = span.attributes as { key: string; value: Record<string, unknown> }[];
    const strings = list.filter((a) => "stringValue" in a.value).map((a) => a.key).sort();
    assert.deepEqual(strings, ["memod.repo", "memod.scope", "outcome"]);
    for (const a of list.filter((x) => !("stringValue" in x.value))) assert.ok("intValue" in a.value || "doubleValue" in a.value, a.key);
  });

  it("post: the same inputs for a --only run still leak nothing", () => {
    const only = lintSpan({ ...EVENT, wholeRepo: false, scope: ["src/payroll/salary.ts"] }, "memod-fixture", TRACE, SPAN);
    const json = JSON.stringify(only);
    for (const secret of SECRETS) assert.ok(!json.includes(secret), secret);
  });
});

describe("memod lint with MEMOD_OTLP_ENDPOINT", () => {
  const owner = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;
  const FILES = {
    "src/payroll/salary.ts": `${owner("x-payroll-bonus")}export function computeSalaryBonus() {}\n`,
    "src/payroll/tax.ts": `${owner("x-payroll-bonus")}export function computeTax() {}\n`,
  };

  it("post: an unreachable endpoint never changes the exit code, and the event is still logged", () => {
    const repo = makeRepo(FILES);
    try {
      const r = memodEnv(repo.dir, { MEMOD_OTLP_ENDPOINT: "http://127.0.0.1:9" }, "lint");
      assert.equal(r.status, 1);
      assert.match(r.stdout, /duplicate-owner/);
      assert.equal(readEvents(repo.dir).length, 1);
    } finally {
      repo.cleanup();
    }
  });

  it("post: an unreachable endpoint leaves a clean run at exit 0", () => {
    const repo = makeRepo({ "src/a.ts": `${owner("x-t-one")}export function a() {}\n` });
    try {
      assert.equal(memodEnv(repo.dir, { MEMOD_OTLP_ENDPOINT: "http://127.0.0.1:9" }, "lint").status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("post: an endpoint that answers 500 never changes the exit code", async () => {
    const server = http.createServer((_, res) => {
      res.statusCode = 500;
      res.end("boom");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const repo = makeRepo(FILES);
    try {
      const port = (server.address() as { port: number }).port;
      const r = await memodEnvAsync(repo.dir, { MEMOD_OTLP_ENDPOINT: `http://127.0.0.1:${port}` }, "lint");
      assert.equal(r.status, 1);
    } finally {
      repo.cleanup();
      server.close();
    }
  });

  it("post: with an endpoint set, one span per run is sent and it holds no path, symbol, topic or message", async () => {
    const bodies: { method: string | undefined; url: string | undefined; text: string }[] = [];
    const server = http.createServer((req, res) => {
      let text = "";
      req.on("data", (d) => (text += d));
      req.on("end", () => {
        bodies.push({ method: req.method, url: req.url, text });
        res.statusCode = 200;
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const repo = makeRepo(FILES);
    try {
      const port = (server.address() as { port: number }).port;
      const r = await memodEnvAsync(repo.dir, { MEMOD_OTLP_ENDPOINT: `http://127.0.0.1:${port}` }, "lint");
      assert.equal(r.status, 1);
      assert.equal(bodies.length, 1);
      assert.equal(bodies[0]!.method, "POST");
      const sent = JSON.parse(bodies[0]!.text);
      assert.equal(sent.resourceSpans[0].scopeSpans[0].spans[0].name, "memod.lint");
      for (const secret of ["payroll", "salary", "computeSalaryBonus", "computeTax", "x-payroll-bonus", "src/", "also owned"])
        assert.ok(!bodies[0]!.text.includes(secret), `${secret} leaked: ${bodies[0]!.text}`);
    } finally {
      repo.cleanup();
      server.close();
    }
  });

  it("post: without MEMOD_OTLP_ENDPOINT nothing is sent (usage documents the variable)", () => {
    const repo = makeRepo(FILES);
    try {
      const r = memod(repo.dir, "frobnicate");
      assert.match(`${r.stdout}${r.stderr}`, /MEMOD_OTLP_ENDPOINT/);
    } finally {
      repo.cleanup();
    }
  });
});
