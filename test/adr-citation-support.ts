/** Helpers for the independent ADR contract suite; scratch repositories are retained. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, makeRepo, readEvents, write } from "./support.ts";

export { git, readEvents, write };
export const ROOT = path.resolve(import.meta.dirname, "..");
export const MAIN = path.join(ROOT, "dist/main.js");
export const fixture = (files: Record<string, string>) => makeRepo(files).dir;
export function command(dir: string, args: string[], main = MAIN, input?: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [main, ...args], {
    cwd: dir, encoding: "utf8", input,
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, MEMOD_OTLP_ENDPOINT: "", ...env },
  });
  assert.ifError(r.error);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
export const lint = (dir: string, ...args: string[]) => command(dir, ["lint", ...args]);
export function source(text = "x because y (adr-0004)", name = "choose") {
  return `/**\n * owns: [[x-intent-policy]]\n * decided: ${text}\n */\nexport function ${name}() {}\n`;
}
export function header(text = "x because adr-0009") {
  return `/**\n * module: [[x-file-policy]]\n * decided: ${text}\n */\n`;
}
export function message(number: string, subject = "choose") {
  return `${subject} cites adr-${number} in a decided tag, but docs/adr holds no ${number}-<title>.md; correct the number, or add docs/adr/${number}-<title>.md`;
}
export const finding = (file = "src/a.ts", line = 5, number = "0004", subject = "choose") =>
  `${file}:${line}  missing-adr  ${message(number, subject)}\n`;
export function expectLint(dir: string, expected: string, ...args: string[]) {
  const r = lint(dir, ...args);
  assert.equal(r.stdout, expected, "CLI findings must match the contract exactly");
  assert.equal(r.status, expected ? 1 : 0, "findings must determine the exit status");
  assert.equal(r.stderr, "");
  return r;
}
export function stats(dir: string) {
  const r = command(dir, ["stats"]);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").filter(l => l.startsWith("missing-adr:"));
}
/** Preserve a removed fixture file under .git so it is absent from the working tree. */
export function setAside(dir: string, file: string) {
  fs.renameSync(path.join(dir, file), path.join(dir, ".git", `preserved-${Date.now()}-${path.basename(file)}`));
}
let legacy: string | undefined;
/** Build the parent of the first rule commit, without consulting current src/. */
export function legacyMain() {
  if (legacy) return legacy;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-pre-adr-"));
  const archive = spawnSync("git", ["archive", "aa65e3f^"], { cwd: ROOT, maxBuffer: 32 * 1024 * 1024 });
  assert.equal(archive.status, 0, archive.stderr.toString());
  const unpack = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
  assert.equal(unpack.status, 0, unpack.stderr.toString());
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
  const build = spawnSync(path.join(ROOT, "node_modules/.bin/tsrs"), ["-p", "tsconfig.build.json"], { cwd: dir, encoding: "utf8" });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  legacy = path.join(dir, "dist/main.js");
  return legacy;
}
