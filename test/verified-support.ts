import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { git, makeRepo, memod } from "./support.ts";

/** Fixtures and temp-repo helpers shared by the verified-*.test.ts files. */
export const MANIFEST = "memod.checks.json";

export const BALANCE = "export function balance(deposits: number[], fees: number[]): number {\n  return deposits.reduce((a, b) => a + b, 0) - fees.reduce((a, b) => a + b, 0);\n}\n";
export const AUDIT = "export function audit(entries: string[]): number {\n  return entries.length;\n}\n";

export interface Parts {
  /** Extra doc-comment lines on `balance`. */
  readonly doc?: string;
  readonly balance?: string;
  readonly audit?: string;
  /** Text before the whole file body. */
  readonly top?: string;
  /** Text between the doc comment and `balance`. */
  readonly gap?: string;
}

/** `balance` carries `verified: ledger-proof`; `audit` does not. */
export function ledger(p: Parts = {}): string {
  return [
    p.top ?? "",
    `/**\n * owns: [[x-books-net-position]]\n * verified: ledger-proof\n${p.doc ?? ""} */\n${p.gap ?? ""}${p.balance ?? BALANCE}\n`,
    `/**\n * owns: [[x-books-entry-tally]]\n */\n${p.audit ?? AUDIT}`,
  ].join("");
}

export function symbolsOf(source: string, file = "src/ledger.ts") {
  const { symbols, problems } = extractRecords(file, source);
  assert.deepEqual(problems, []);
  return { balance: symbols.find((s) => s.symbol === "balance")!, audit: symbols.find((s) => s.symbol === "audit")! };
}

export const repos: { dir: string; cleanup: () => void }[] = [];
export function repoWith(files: Record<string, string>) {
  const repo = makeRepo(files);
  repos.push(repo);
  return repo;
}
after(() => repos.forEach((r) => r.cleanup()));

export const manifestPath = (dir: string) => path.join(dir, MANIFEST);
export const manifestText = (dir: string) => fs.readFileSync(manifestPath(dir), "utf8");
export const manifestJson = (dir: string) => JSON.parse(manifestText(dir)) as Record<string, { run: string; covered: Record<string, string> }>;
export const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");

/** Replaces `from` by `to` in a file of the repo; `from` must occur exactly once. */
export function edit(dir: string, file: string, from: string, to: string): void {
  const text = read(dir, file);
  assert.equal(text.split(from).length - 1, 1, `${JSON.stringify(from)} must occur once in ${file}`);
  fs.writeFileSync(path.join(dir, file), text.replace(from, to));
}

export const LEDGER = "src/ledger.ts";
export const LEDGER_ID = `${LEDGER}#balance`;
export const manifestOf = (run: string, extra: Record<string, unknown> = {}) => `${JSON.stringify({ "ledger-proof": { run, covered: {} }, ...extra }, null, 2)}\n`;

/** A repo whose `ledger-proof` check covers `balance` in src/ledger.ts. `balance` is tagged, `audit` is not. */
export function ledgerRepo(run = "true", extraFiles: Record<string, string> = {}, extraChecks: Record<string, unknown> = {}) {
  return repoWith({ [LEDGER]: ledger(), [MANIFEST]: manifestOf(run, extraChecks), ...extraFiles });
}

/** A ledger repo after a passing verify and a commit, so the working tree equals HEAD and lint is clean. */
export function verifiedRepo() {
  const repo = ledgerRepo();
  assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 0);
  git(repo.dir, "add", "-A");
  git(repo.dir, "commit", "-q", "-m", "verified");
  const clean = memod(repo.dir, "lint");
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  return repo;
}

export const OTHER_SOURCE = "/**\n * owns: [[x-misc-sample]]\n * verified: other-check\n */\nexport function thing(): number {\n  return 1;\n}\n";
export const OTHER_ENTRY = { "other-check": { run: "echo keep this exact text", covered: { "src/other.ts#thing": "0123456789abcdef" } } };
