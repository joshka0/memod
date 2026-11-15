/**
 * Audit: I1 bun install, I2 pnpm install, I3 npm install -> install per manager.
 * I5 -> lint; I6 -> staged tagged/untagged hook; I8 -> installed manifest/logs;
 * I9 -> empty-tree reinstall plus lint and hooks; I10 -> unavailable registry;
 * I11 -> development prepare/build/suite. I4 is absent from the failure list.
 * I7 NOT covered: this runner cannot enforce registry-only egress for managers
 * and git while preserving registry access. Empty caches alone do not prove it.
 * H8 environment matrix belongs to release.test.ts and is only partly covered.
 * Run separately: node test/release-install/run.mjs. All installs use sfw.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fixture, ROOT, ENV, run, ok, git, write, success, manifest } from '../release-support.mjs';
const reportPath = path.join(import.meta.dirname, 'report.json');
const report = { source: '', release: '', versions: {}, managers: {}, development: [], coverage: { absent: ['I4'], uncovered: ['I7'], partial: ['H8'] } };
const save = () => fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
function check(rows, item, command, action) {
  const row = { item, command, status: null, verdict: 'fail', stdout: '', stderr: '' }; rows.push(row);
  try { const r = action(); if (r) Object.assign(row, r); row.verdict = 'pass'; }
  catch (e) { row.error = String(e); if (e.result) Object.assign(row, e.result); }
  save(); return row;
}
function expect(r, status) { if (r.status !== status) { const e = new Error(`expected exit ${status}, got ${r.status}: ${r.stdout}\n${r.stderr}`); e.result = r; throw e; } return r; }
function consumer(home, name) {
  const dir = path.join(home, name); fs.mkdirSync(dir); git(dir, 'init', '-q'); git(dir, 'config', 'user.name', 'Consumer'); git(dir, 'config', 'user.email', 'consumer@test.invalid'); git(dir, 'config', 'core.hooksPath', '/dev/null'); git(dir, 'config', 'commit.gpgsign', 'false');
  write(dir, '.gitignore', 'node_modules\n'); write(dir, 'src/hello.ts', '/** owns: [[consumer-welcome-message]] */\nexport function greet() { return "hello"; }\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'Tagged source'); return dir;
}
function hook(dir, env) {
  const bin = path.join(dir, 'node_modules/.bin/memod');
  write(dir, 'src/hello.ts', '/** owns: [[consumer-welcome-message]] */\nexport function greet() { return "welcome"; }\n'); git(dir, 'add', 'src/hello.ts');
  const good = expect(run(dir, bin, ['hook', 'pre-commit'], { env }), 0);
  write(dir, 'src/hello.ts', '/** owns: [[consumer-welcome-message]] */\nexport function greet() { return "welcome"; }\nexport function untagged() {}\n'); git(dir, 'add', 'src/hello.ts');
  const bad = expect(run(dir, bin, ['hook', 'pre-commit'], { env }), 1); assert.match(bad.stdout + bad.stderr, /untagged-export/);
  git(dir, 'show', 'HEAD:src/hello.ts'); write(dir, 'src/hello.ts', git(dir, 'show', 'HEAD:src/hello.ts') + '\n'); git(dir, 'add', 'src/hello.ts');
  return { status: 0, stdout: JSON.stringify({ tagged: good, untagged: bad }), stderr: '' };
}
let server;
const f = fixture();
try {
  report.source = git(f.dir, 'rev-parse', 'HEAD'); report.release = success(f);
  for (const manager of ['bun', 'pnpm', 'npm']) report.versions[manager] = ok(run(f.dir, manager, ['--version']));
  const serving = path.join(f.home, 'http'); fs.mkdirSync(serving);
  git(f.home, 'clone', '-q', '--bare', '--no-local', f.dir, path.join(serving, 'memod.git')); git(path.join(serving, 'memod.git'), 'update-server-info');
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening'); const address = socket.address(); assert.ok(address && typeof address === 'object'); const port = address.port; await new Promise(resolve => socket.close(resolve));
  server = spawn('python3', ['-u', '-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: serving, env: ENV, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('HTTP server did not start')), 10000); server.once('error', reject); server.once('exit', c => reject(new Error(`HTTP server exited ${c}`))); server.stdout.on('data', d => { if (String(d).includes('Serving HTTP')) { clearTimeout(timer); resolve(); } }); });
  report.serverPid = server.pid;
  const url = `git+http://127.0.0.1:${port}/memod.git#${report.release}`;
  for (const [manager, installId] of [['bun', 'I1'], ['pnpm', 'I2'], ['npm', 'I3']]) {
    const rows = []; report.managers[manager] = rows;
    const dir = consumer(f.home, 'consumer-' + manager);
    write(dir, 'package.json', JSON.stringify({ name: 'release-consumer', private: true, devDependencies: { memod: url } }, null, 2));
    const env = { ...ENV, CI: '1', npm_config_cache: path.join(f.home, manager + '-npm-cache'), BUN_INSTALL_CACHE_DIR: path.join(f.home, manager + '-bun-cache') };
    assert.notEqual(run(dir, 'which', ['tsrs'], { env }).status, 0, 'consumer PATH has no compiler');
    const args = [manager, 'install', ...(manager === 'npm' ? ['--allow-git=root'] : []), ...(manager === 'pnpm' ? ['--store-dir', path.join(f.home, 'pnpm-store')] : [])];
    let install;
    check(rows, installId, ['sfw', ...args].join(' '), () => { install = expect(run(dir, 'sfw', args, { env }), 0); assert.ok(fs.existsSync(path.join(dir, 'node_modules/.bin/memod')), 'installed bin link exists'); return install; });
    check(rows, 'I5', 'node_modules/.bin/memod lint', () => expect(run(dir, path.join(dir, 'node_modules/.bin/memod'), ['lint'], { env }), 0));
    check(rows, 'I6', 'node_modules/.bin/memod hook pre-commit (tagged; untagged)', () => hook(dir, env));
    check(rows, 'I8', 'read installed package.json; inspect lifecycle output and dependency tree', () => {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules/memod/package.json'), 'utf8')); assert.equal(m.memodSource, report.source); assert.equal('scripts' in m, false); assert.equal('devDependencies' in m, false);
      assert.equal(fs.existsSync(path.join(dir, 'node_modules/.bin/tsrs')), false); assert.equal(fs.existsSync(path.join(dir, 'node_modules/memod/node_modules/tsrs')), false);
      assert.doesNotMatch((install?.stdout ?? '') + (install?.stderr ?? ''), /(?:memod[^\n]*(?:prepare|postinstall)|tsrs -p)/i); return { status: 0, stdout: JSON.stringify(m), stderr: '' };
    });
    check(rows, 'I9', ['remove consumer node_modules;', 'sfw', ...args, '; memod lint; memod hook pre-commit'].join(' '), () => {
      fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true }); const r = expect(run(dir, 'sfw', args, { env }), 0);
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules/memod/package.json'), 'utf8')); assert.equal(m.version, manifest(f, report.release).version); assert.equal(m.memodSource, report.source);
      expect(run(dir, path.join(dir, 'node_modules/.bin/memod'), ['lint'], { env }), 0); hook(dir, env); return r;
    });
    check(rows, 'I10', `sfw ${manager} install --registry=http://127.0.0.1:1 (empty caches)`, () => {
      const unavailable = consumer(f.home, manager + '-unavailable'); write(unavailable, 'package.json', fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const isolated = { ...env, npm_config_cache: path.join(f.home, manager + '-unavailable-npm-cache'), BUN_INSTALL_CACHE_DIR: path.join(f.home, manager + '-unavailable-bun-cache'), npm_config_fetch_retries: '0', npm_config_fetch_timeout: '3000' };
      const badArgs = [...args, '--registry=http://127.0.0.1:1', ...(manager === 'pnpm' ? ['--store-dir', path.join(f.home, 'unavailable-store'), '--fetch-retries=0', '--fetch-timeout=3000'] : [])];
      const r = run(unavailable, 'sfw', badArgs, { env: isolated, timeout: 120000 }); assert.notEqual(r.status, 0); assert.match(r.stdout + r.stderr, /oxc-parser|127\.0\.0\.1:1\b|ECONNREFUSED/i); assert.doesNotMatch(r.stdout + r.stderr, /Cannot obtain needed object|fetch failed|InstallFailed cloning/i); assert.doesNotMatch(r.stdout + r.stderr, /tsrs.*not found|prepare script.*127/i); return r;
    });
    rows.push({ item: 'I7', command: 'registry-only network policy with empty caches', status: null, verdict: 'not-covered', reason: 'No egress enforcement available to this runner.' }); save();
  }
  check(report.development, 'I11', 'sfw pnpm install --frozen-lockfile; pnpm build; systemd-run --user --scope -q -p MemoryMax=6G -p CPUQuota=400% pnpm test', () => {
    const dev = fixture(); try {
      fs.unlinkSync(path.join(dev.dir, 'node_modules'));
      const install = expect(run(dev.dir, 'sfw', ['pnpm', 'install', '--frozen-lockfile'], { env: { ...ENV, CI: '1' } }), 0);
      assert.ok(fs.existsSync(path.join(dev.dir, 'dist/main.js')), 'development prepare emits dist'); assert.match(install.stdout + install.stderr, /prepare|tsrs/);
      const build = expect(run(dev.dir, 'pnpm', ['build']), 0);
      const suite = expect(run(dev.dir, 'systemd-run', ['--user', '--scope', '-q', '-p', 'MemoryMax=6G', '-p', 'CPUQuota=400%', 'pnpm', 'test']), 0);
      return { status: 0, stdout: JSON.stringify({ install, build, suite }), stderr: '' };
    } finally { dev.cleanup(); }
  });
} catch (e) { report.error = String(e); }
finally {
  if (server && server.exitCode === null) { server.kill('SIGTERM'); await once(server, 'exit'); }
  report.serverStopped = !server || server.exitCode !== null || server.signalCode !== null;
  f.cleanup(); report.scratchRemoved = !fs.existsSync(f.home); save();
}
const rows = [...Object.values(report.managers).flat(), ...report.development];
for (const [manager, results] of Object.entries(report.managers)) console.log(manager + ': ' + results.map(r => `${r.item}=${r.verdict}(${r.status})`).join(' '));
console.log('development: ' + report.development.map(r => `${r.item}=${r.verdict}(${r.status})`).join(' '));
console.log(`Report: ${reportPath}`);
if (report.error) console.error(report.error);
process.exitCode = report.error || rows.some(r => r.verdict === 'fail') ? 1 : 0;
