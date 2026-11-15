/**
 * Audit: fixture and command helpers for R1–R15/H1–H10 in release.test.ts,
 * I1–I3/I5–I11 in release-install/run.mjs, and release-plants.mjs.
 * No item is owned by this file. These helpers run real git, pack and CLI commands.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
export const ROOT = path.resolve(import.meta.dirname, '..');
export const ENV = { ...process.env, PATH: [path.join(os.homedir(), '.local/share/mise/installs/pnpm/12.11.2'), path.join(os.homedir(), '.bun/bin'), path.join(os.homedir(), '.npm-global/bin'), process.env.PATH].join(':') };
export function run(cwd, command, args = [], extra = {}) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: ENV, ...extra });
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
}
export function ok(r) { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.trim(); }
export function git(dir, ...args) { return ok(run(dir, 'git', args)); }
export function write(dir, name, text) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
export function commit(f, message = 'Source change') { git(f.dir, 'add', '-A'); git(f.dir, 'commit', '-qm', message); return git(f.dir, 'rev-parse', 'HEAD'); }
export function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'memod-release-tests-'));
  const dir = path.join(home, 'repo');
  ok(run(home, 'git', ['clone', '-q', '--shared', '--single-branch', '--branch', 'release-branch', ROOT, dir]));
  git(dir, 'checkout', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Release test'], ['user.email', 'release@test.invalid'], ['core.hooksPath', '/dev/null'], ['commit.gpgsign', 'false']]) git(dir, 'config', key, value);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '\nnode_modules\n');
  const tmp = path.join(home, 'tmp'); fs.mkdirSync(tmp);
  const f = { home, dir, tmp, existingScratch: [], env: { ...ENV, TMPDIR: tmp }, cleanup() { fs.rmSync(home, { recursive: true, force: true }); } };
  if (process.env.MEMOD_RELEASE_SCRIPT) {
    fs.copyFileSync(process.env.MEMOD_RELEASE_SCRIPT, path.join(dir, 'scripts/release.mjs'));
    commit(f, 'Planted release command');
  }
  return f;
}
export function release(f, cwd = f.dir) { return run(cwd, process.execPath, [path.join(f.dir, 'scripts/release.mjs')], { env: f.env }); }
export function snapshot(f) {
  return { refs: git(f.dir, 'show-ref'), status: git(f.dir, 'status', '--porcelain=v1', '--untracked-files=all'), diff: git(f.dir, 'diff', 'HEAD', '--binary'), index: fs.readFileSync(path.join(f.dir, '.git/index')).toString('hex'), head: fs.readFileSync(path.join(f.dir, '.git/HEAD'), 'utf8') };
}
export function cleanScratch(f, result) {
  const paths = [...result.stderr.matchAll(/Release scratch: (.+)/g)].map(m => m[1]);
  for (const p of paths) assert.equal(fs.existsSync(p), false, `scratch removed: ${p}`);
  assert.deepEqual(fs.readdirSync(f.tmp).filter(n => n.startsWith('memod-release-') && !f.existingScratch.includes(n)), [], 'no release scratch remains');
  assert.ok(fs.existsSync(path.join(f.dir, 'node_modules/.bin/tsrs')), 'linked dependencies survive');
}
export function success(f, result = release(f)) {
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^[a-f0-9]{40}\n$/, 'stdout is exactly one full release id');
  cleanScratch(f, result); return result.stdout.trim();
}
export function refuse(f, before, result, cause) {
  assert.notEqual(result.status, 0, 'command must refuse');
  assert.equal(result.stdout, '', 'refusal prints no release id');
  assert.match(result.stderr, cause);
  assert.deepEqual(snapshot(f), before, 'refusal preserves refs, checkout and index');
  cleanScratch(f, result);
}
export function manifest(f, ref) { return JSON.parse(git(f.dir, 'show', `${ref}:package.json`)); }
export function changeManifest(f, change) {
  const file = path.join(f.dir, 'package.json'); const m = JSON.parse(fs.readFileSync(file, 'utf8')); change(m); fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n'); return commit(f);
}
export function tree(f, ref) { return git(f.dir, 'rev-parse', `${ref}^{tree}`); }
export function entries(f, ref) { return git(f.dir, 'ls-tree', '-r', ref).split('\n').map(line => { const [meta, name] = line.split('\t'); const [mode, , hash] = meta.split(' '); return { name, mode, hash }; }); }
export function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
export function files(dir, prefix = '') {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(dir, path.join(prefix, e.name)) : [{ name: path.join(prefix, e.name), mode: fs.statSync(path.join(dir, prefix, e.name)).mode & 0o111 ? '100755' : '100644', hash: hash(fs.readFileSync(path.join(dir, prefix, e.name))) }]);
}
// Faults operate at actual subprocess boundaries. The default path always runs the real tool.
export function intercept(f, tool, body) {
  const bin = path.join(f.home, 'bin'); fs.mkdirSync(bin, { recursive: true });
  const real = ok(run(f.dir, 'which', [tool]));
  const file = path.join(bin, tool);
  write(bin, tool, `#!${process.execPath}\nimport fs from 'node:fs';\nimport path from 'node:path';\nimport {spawnSync} from 'node:child_process';\nconst args=process.argv.slice(2);\nconst real=${JSON.stringify(real)};\nconst call=(a=args)=>spawnSync(real,a,{stdio:'inherit',env:process.env});\n${body}\nconst r=call(); process.exit(r.status ?? 127);\n`);
  // No package scope is inherited by this wrapper.
  write(bin, 'package.json', '{"type":"module"}'); fs.chmodSync(file, 0o755);
  f.env.PATH = bin + ':' + f.env.PATH;
}
