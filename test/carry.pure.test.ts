import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCarryContext,
  CARRY_MAX_BYTES,
  carryItems,
  formatCarry,
  indexFromCacheEntries,
  normalizeCarryFile,
  parseCarrySessionState,
  parseClaudeHookInput,
  recordCarrySession,
  type CarryEntry,
} from "../src/carry.pure.ts";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { extractRecords } from "../src/extract.pure.ts";
import type { Index } from "../src/types.ts";

const ENCODER = new TextEncoder();
const byteLength = (text: string) => ENCODER.encode(text).length;

function tsIndex(files: Record<string, string>): Index {
  const extracted = Object.entries(files).map(([file, text]) => extractRecords(file, text));
  const all = extracted.flatMap((e) => e.symbols);
  return {
    files: extracted.map((e) => e.file),
    symbols: all.filter((s) => s.member !== true),
    members: all.filter((s) => s.member === true),
    problems: extracted.flatMap((e) => e.problems),
  };
}

describe("carry.pure: selection and 1-hop uses", () => {
  it("collects direct decided, premise, and verified tags on symbols and file header", () => {
    const index = tsIndex({
      "src/ledger.ts": [
        "/**",
        " * module: [[x-books]]",
        " * decided: integer cents everywhere because floats drift on tax",
        " * premise: 114722+1",
        " */",
        "/**",
        " * owns: [[x-books-net]]",
        " * verified: ledger-proof",
        " * decided: subtract fees after rebates because rebates reduce taxable base",
        " * pre: deposits are non-negative",
        " * post: returns net cents",
        " */",
        "export function balance(deposits: number, fees: number): number {",
        "  return deposits - fees;",
        "}",
      ].join("\n"),
    });

    const items = carryItems(index, { file: "src/ledger.ts" });
    assert.deepEqual(items, [
      { relation: "direct", file: "src/ledger.ts", symbol: "balance", kind: "verified", text: "ledger-proof" },
      { relation: "direct", file: "src/ledger.ts", symbol: undefined, kind: "premise", text: "114722+1" },
      { relation: "direct", file: "src/ledger.ts", symbol: undefined, kind: "decided", text: "integer cents everywhere because floats drift on tax" },
      { relation: "direct", file: "src/ledger.ts", symbol: "balance", kind: "decided", text: "subtract fees after rebates because rebates reduce taxable base" },
    ]);

    const block = buildCarryContext(index, { file: "src/ledger.ts" });
    assert.ok(block.startsWith("memod carry (src/ledger.ts):\n"));
    assert.match(block, /- verified \[balance\]: ledger-proof/);
    assert.match(block, /- premise \[header\]: 114722\+1/);
    assert.match(block, /- decided \[header\]: integer cents everywhere/);
    assert.match(block, /- decided \[balance\]: subtract fees after rebates/);
    assert.doesNotMatch(block, /owns|pre:|post:/);
    assert.ok(byteLength(block) <= CARRY_MAX_BYTES, `expected <= ${CARRY_MAX_BYTES} bytes, got ${byteLength(block)}`);
  });

  it("collects 1-hop outgoing and incoming uses neighbors, follows re-exports, and excludes 2-hop neighbors and unrelated symbols", () => {
    const index = tsIndex({
      "src/caller.ts": [
        'import { run } from "./target.ts";',
        "/**",
        " * owns: [[x-app-entry]]",
        " * verified: caller-proof",
        " */",
        "export function entry() { return run(); }",
      ].join("\n"),
      "src/target.ts": [
        'import { helper } from "./barrel.ts";',
        "/**",
        " * owns: [[x-app-run]]",
        " */",
        "export function run() { return helper(); }",
      ].join("\n"),
      "src/barrel.ts": 'export { helper } from "./dep.ts";\n',
      "src/dep.ts": [
        'import { deep } from "./twohop.ts";',
        "/**",
        " * owns: [[x-app-helper]]",
        " * decided: retry once because transient resets recover immediately",
        " * premise: 200+3",
        " */",
        "export function helper() { return deep(); }",
        "/**",
        " * owns: [[x-app-unrelated]]",
        " * decided: unrelated sibling must not appear because target does not use it",
        " */",
        "export function unrelated() { return 0; }",
      ].join("\n"),
      "src/twohop.ts": [
        "/**",
        " * owns: [[x-app-deep]]",
        " * decided: two-hop secret must never appear because carry is strictly 1-hop",
        " * verified: twohop-proof",
        " */",
        "export function deep() { return 1; }",
      ].join("\n"),
    });

    const items = carryItems(index, { file: "src/target.ts" });
    assert.deepEqual(items, [
      { relation: "uses", file: "src/dep.ts", symbol: "helper", kind: "premise", text: "200+3" },
      { relation: "uses", file: "src/dep.ts", symbol: "helper", kind: "decided", text: "retry once because transient resets recover immediately" },
      { relation: "used-by", file: "src/caller.ts", symbol: "entry", kind: "verified", text: "caller-proof" },
    ]);

    const block = buildCarryContext(index, { file: "src/target.ts" });
    assert.match(block, /- premise \[uses src\/dep\.ts#helper\]: 200\+3/);
    assert.match(block, /- decided \[uses src\/dep\.ts#helper\]: retry once/);
    assert.match(block, /- verified \[used-by src\/caller\.ts#entry\]: caller-proof/);
    assert.doesNotMatch(block, /twohop|two-hop|unrelated/);
  });

  it("returns empty string on routine files with no carry tags on file or 1-hop uses neighbors", () => {
    const index = tsIndex({
      "src/a.ts": 'import { b } from "./b.ts";\n/**\n * owns: [[x-routine-a]]\n * pre: x > 0\n */\nexport function a(x: number) { return b(x); }\n',
      "src/b.ts": '/**\n * owns: [[x-routine-b]]\n * post: returns x + 1\n */\nexport function b(x: number) { return x + 1; }\n',
      "src/c.ts": '/**\n * owns: [[x-other-c]]\n * decided: disconnected decision because c is not a neighbor\n */\nexport function c() { return 3; }\n',
    });

    assert.deepEqual(carryItems(index, { file: "src/a.ts" }), []);
    assert.equal(buildCarryContext(index, { file: "src/a.ts" }), "");
  });

  it("deduplicates identical tags across direct and 1-hop neighbors keeping highest-priority carrier", () => {
    const index = tsIndex({
      "src/a.ts": [
        'import { b } from "./b.ts";',
        "/**",
        " * owns: [[x-dedupe-a]]",
        " * verified: shared-proof",
        " * verified: shared-proof",
        " * decided: same rationale because one rule governs both",
        " */",
        "export function a() { return b(); }",
      ].join("\n"),
      "src/b.ts": [
        "/**",
        " * owns: [[x-dedupe-b]]",
        " * verified: shared-proof",
        " * decided: same rationale because one rule governs both",
        " */",
        "export function b() { return 1; }",
      ].join("\n"),
    });

    const items = carryItems(index, { file: "src/a.ts" });
    assert.deepEqual(items, [
      { relation: "direct", file: "src/a.ts", symbol: "a", kind: "verified", text: "shared-proof" },
      { relation: "direct", file: "src/a.ts", symbol: "a", kind: "decided", text: "same rationale because one rule governs both" },
    ]);
  });

  it("scopes to an optional symbol or line range when provided", () => {
    const source = [
      "/**",
      " * owns: [[x-scope-first]]",
      " * verified: first-proof",
      " */",
      "export function first() {",
      "  return 1;",
      "}",
      "/**",
      " * owns: [[x-scope-second]]",
      " * decided: second stays pure because tests call it directly",
      " */",
      "export function second() {",
      "  return first();",
      "}",
    ].join("\n");
    const index = tsIndex({ "src/multi.ts": source });

    // Scoping to `first`: direct `first` + 1-hop `used-by` `second`
    const bySymbol = carryItems(index, { file: "src/multi.ts", symbol: "first" });
    assert.deepEqual(bySymbol, [
      { relation: "direct", file: "src/multi.ts", symbol: "first", kind: "verified", text: "first-proof" },
      { relation: "used-by", file: "src/multi.ts", symbol: "second", kind: "decided", text: "second stays pure because tests call it directly" },
    ]);

    // Scoping to `second` via line range: direct `second` + 1-hop `uses` `first`
    const byRange = carryItems(index, { file: "src/multi.ts", range: { startLine: 12, endLine: 14 } });
    assert.deepEqual(byRange, [
      { relation: "direct", file: "src/multi.ts", symbol: "second", kind: "decided", text: "second stays pure because tests call it directly" },
      { relation: "uses", file: "src/multi.ts", symbol: "first", kind: "verified", text: "first-proof" },
    ]);
  });

  it("resolves 1-hop uses neighbors in Rust and Swift files", () => {
    const rsExtracted = [
      extractRustRecords(
        "src/lib.rs",
        [
          "mod store;",
          "use crate::store::save;",
          "/// owns: [[x-rs-run]]",
          "pub fn run() {",
          "    save();",
          "}",
        ].join("\n"),
      ),
      extractRustRecords(
        "src/store.rs",
        [
          "/// owns: [[x-rs-save]]",
          "/// decided: fsync before rename because crash safety requires durable writes",
          "pub fn save() {}",
        ].join("\n"),
      ),
    ];
    const rsAll = rsExtracted.flatMap((e) => e.symbols);
    const rsIndex: Index = {
      files: rsExtracted.map((e) => e.file),
      symbols: rsAll.filter((s) => s.member !== true),
      members: rsAll.filter((s) => s.member === true),
      problems: [],
    };
    const rsItems = carryItems(rsIndex, { file: "src/lib.rs" });
    assert.equal(rsItems.length, 1);
    assert.equal(rsItems[0]!.relation, "uses");
    assert.equal(rsItems[0]!.file, "src/store.rs");
    assert.equal(rsItems[0]!.symbol, "save");

    const swExtracted = [
      extractSwiftRecords(
        "Sources/App.swift",
        [
          "/// owns: [[x-sw-run]]",
          "public func run() {",
          "    persist()",
          "}",
        ].join("\n"),
      ),
      extractSwiftRecords(
        "Sources/Store.swift",
        [
          "/// owns: [[x-sw-persist]]",
          "/// verified: swift-store-proof",
          "public func persist() {}",
        ].join("\n"),
      ),
    ];
    const swAll = swExtracted.flatMap((e) => e.symbols);
    const swIndex: Index = {
      files: swExtracted.map((e) => e.file),
      symbols: swAll.filter((s) => s.member !== true),
      members: swAll.filter((s) => s.member === true),
      problems: [],
    };
    const swItems = carryItems(swIndex, { file: "Sources/App.swift" });
    assert.equal(swItems.length, 1);
    assert.equal(swItems[0]!.relation, "uses");
    assert.equal(swItems[0]!.file, "Sources/Store.swift");
    assert.equal(swItems[0]!.symbol, "persist");
  });
});

describe("carry.pure: byte-cap formatting and truncation", () => {
  it("hard-caps huge carry blocks at maxBytes and emits (+N more; run `memod history <file>`) trailer", () => {
    const entries: CarryEntry[] = Array.from({ length: 20 }, (_, i) => ({
      relation: i < 5 ? "direct" : "uses",
      file: i < 5 ? "src/big.ts" : `src/dep-${i}.ts`,
      symbol: `fn${i}`,
      kind: "decided",
      text: `decision number ${i} keeps strict ordering because downstream consumers depend on stable replay #${i}`,
    }));

    const out = formatCarry("src/big.ts", entries, CARRY_MAX_BYTES);
    assert.ok(byteLength(out) <= CARRY_MAX_BYTES, `got ${byteLength(out)} bytes > ${CARRY_MAX_BYTES}`);
    assert.match(out, /\(\+\d+ more; run `memod history src\/big\.ts`\)$/);
    assert.ok(out.includes("decision number 0"), "highest-priority entry must be preserved");
    assert.doesNotMatch(out, /memod topics|choose a topic/i);
  });

  it("truncates even a single gigantic entry safely across multi-byte UTF-8 boundaries", () => {
    const giant: CarryEntry = {
      relation: "direct",
      file: "src/utf8.ts",
      symbol: "render",
      kind: "decided",
      text: `${"日本語🚀".repeat(120)} because unicode must never split`,
    };

    const out = formatCarry("src/utf8.ts", [giant, { ...giant, text: "second because also present" }], 200);
    assert.ok(byteLength(out) <= 200, `got ${byteLength(out)} bytes > 200`);
    assert.ok(!out.includes("\uFFFD"), "must not produce replacement characters");
    assert.match(out, /\.\.\./);
    assert.match(out, /\(\+1 more; run `memod history src\/utf8\.ts`\)$/);
  });

  it("returns empty string for empty entries or non-positive maxBytes", () => {
    assert.equal(formatCarry("src/a.ts", []), "");
    assert.equal(
      formatCarry("src/a.ts", [{ relation: "direct", file: "src/a.ts", symbol: "f", kind: "verified", text: "c" }], 0),
      "",
    );
  });
});

describe("carry.pure: hook input, session dedupe, and cache reconstruction", () => {
  it("parses Claude PostToolUse payloads with optional session_id, symbol, and range", () => {
    assert.deepEqual(
      parseClaudeHookInput(JSON.stringify({ session_id: " s-1 ", tool_input: { file_path: "/repo/src/a.ts", symbol: "run", start_line: 10, end_line: 20 } })),
      { filePath: "/repo/src/a.ts", sessionId: "s-1", symbol: "run", range: { startLine: 10, endLine: 20 } },
    );
    assert.deepEqual(
      parseClaudeHookInput(JSON.stringify({ tool_input: { file_path: "/repo/src/a.ts" } })),
      { filePath: "/repo/src/a.ts", sessionId: undefined, symbol: undefined, range: undefined },
    );
    assert.equal(parseClaudeHookInput("not json"), undefined);
    assert.equal(parseClaudeHookInput(JSON.stringify({ tool_input: {} })), undefined);
  });

  it("deduplicates per (session_id, normalized_file_path), handles missing session_id, and bounds session count", () => {
    const empty = parseCarrySessionState(undefined);
    assert.deepEqual(empty, { version: 1, sessions: {} });
    assert.deepEqual(parseCarrySessionState("{corrupt"), { version: 1, sessions: {} });
    assert.deepEqual(parseCarrySessionState('{"version":2,"sessions":{}}'), { version: 1, sessions: {} });

    // Missing session_id: never fires, never mutates
    const noSess = recordCarrySession(empty, undefined, "src/a.ts");
    assert.equal(noSess.firstEdit, false);
    assert.deepEqual(noSess.state, empty);

    // First edit to (s1, src/a.ts)
    const r1 = recordCarrySession(empty, "s1", "./src//a.ts");
    assert.equal(r1.firstEdit, true);
    assert.deepEqual(r1.state.sessions["s1"], ["src/a.ts"]);

    // Repeat edit to same (s1, src/a.ts) with different formatting
    const r2 = recordCarrySession(r1.state, "s1", "src/a.ts");
    assert.equal(r2.firstEdit, false);

    // Different file in same session
    const r3 = recordCarrySession(r2.state, "s1", "src/b.ts");
    assert.equal(r3.firstEdit, true);
    assert.deepEqual(r3.state.sessions["s1"], ["src/a.ts", "src/b.ts"]);

    // Same file in a new session
    const r4 = recordCarrySession(r3.state, "s2", "src/a.ts");
    assert.equal(r4.firstEdit, true);

    // Max session eviction keeps most recent sessions
    const r5 = recordCarrySession(r4.state, "s3", "src/a.ts", 2);
    assert.equal(r5.firstEdit, true);
    assert.deepEqual(Object.keys(r5.state.sessions), ["s2", "s3"]);
    assert.equal(normalizeCarryFile("./src\\nested//file.ts"), "src/nested/file.ts");
  });

  it("reconstructs Index from cache entries with fresh overrides taking precedence", () => {
    const oldA = extractRecords("src/a.ts", "/** owns: [[x-old-a]] */\nexport function a() {}\n");
    const newA = extractRecords("src/a.ts", "/**\n * owns: [[x-new-a]]\n * decided: fresh because edited\n */\nexport function a() {}\n");
    const b = extractRecords("src/b.ts", "/** owns: [[x-keep-b]] */\nexport function b() {}\n");

    const index = indexFromCacheEntries({ "src/a.ts\0blob1": oldA, "src/b.ts\0blob2": b }, [newA]);
    assert.deepEqual(index.files.map((f) => f.file), ["src/a.ts", "src/b.ts"]);
    assert.equal(carryItems(index, { file: "src/a.ts" }).length, 1);
    assert.match(carryItems(index, { file: "src/a.ts" })[0]!.text, /fresh because edited/);
  });
});
