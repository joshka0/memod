/**
 * Audit: I1 bun install, I2 pnpm install, I3 npm install -> install per manager.
 * I5 -> lint; I6 -> staged tagged/untagged hook; I8 -> installed manifest/logs;
 * I9 -> empty-tree reinstall plus lint and hooks; I10 -> unavailable registry;
 * I11 -> development prepare/build/suite. I4 is absent from the failure list.
 * I7 NOT covered: this runner cannot enforce registry-only egress for managers
 * and git while preserving registry access. Empty caches alone do not prove it.
 * H8 environment matrix belongs to release.test.ts and is only partly covered.
 * Run separately: node test/release-install/run.mjs. All installs use sfw.
 * pnpm uses one resolved binary; its version is checked through sfw in source,
 * consumer and development folders. I10 rejects usage errors and timeouts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fixture, ROOT, ENV, run, ok, git, write, success, manifest } from '../release-support.mjs';
const pnpmBinary = fs.realpathSync(ok(run(ROOT, 'which', ['pnpm'])));
const runEnv = { ...ENV, PATH: path.dirname(pnpmBinary) + ':' + ENV.PATH };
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
function expectRegistryFailure(r) {
  try {
    const output = r.stdout + r.stderr;
    assert.ok(Number.isInteger(r.status) && r.status > 0, 'manager must exit nonzero, not time out');
    assert.doesNotMatch(output, /\busage:|\bEUSAGE\b|(?:unexpected|unknown|unrecognized|unsupported|invalid) (?:argument|option)|ERR_PNPM_(?:UNKNOWN|INVALID)_OPTION/i, 'argument errors do not prove registry failure');
    assert.match(output, /ECONNREFUSED|ConnectionRefused|Connection refused|ERR_PNPM_RESOLVING_NPM_RESOLVER_NETWORK_ERROR/i, 'manager reports a dependency connection error');
    assert.match(output, /oxc-parser/, 'the unavailable runtime dependency is named');
    assert.doesNotMatch(output, /Cannot obtain needed object|fetch failed|InstallFailed cloning/i);
    assert.doesNotMatch(output, /tsrs.*not found|prepare script.*127/i);
    return r;
  } catch (e) { e.result = r; throw e; }
}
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
  f.env.PATH = runEnv.PATH;
  report.pnpm = { binary: pnpmBinary, versionCommand: ['sfw', pnpmBinary, '--version'], version: ok(run(f.dir, 'sfw', [pnpmBinary, '--version'], { env: runEnv })) };
  const declared = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).packageManager;
  assert.equal('pnpm@' + report.pnpm.version, declared, 'resolved pnpm matches the declared package manager');
  report.source = git(f.dir, 'rev-parse', 'HEAD'); report.release = success(f);
  for (const manager of ['bun', 'pnpm', 'npm']) report.versions[manager] = manager === 'pnpm' ? report.pnpm.version : ok(run(f.dir, manager, ['--version'], { env: runEnv }));
  const serving = path.join(f.home, 'http'); fs.mkdirSync(serving);
  git(f.home, 'clone', '-q', '--bare', '--no-local', f.dir, path.join(serving, 'memod.git')); git(path.join(serving, 'memod.git'), 'update-server-info');
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening'); const address = socket.address(); assert.ok(address && typeof address === 'object'); const port = address.port; await new Promise(resolve => socket.close(resolve));
  server = spawn('python3', ['-u', '-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: serving, env: runEnv, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('HTTP server did not start')), 10000); server.once('error', reject); server.once('exit', c => reject(new Error(`HTTP server exited ${c}`))); server.stdout.on('data', d => { if (String(d).includes('Serving HTTP')) { clearTimeout(timer); resolve(); } }); });
  report.serverPid = server.pid;
  const url = `git+http://127.0.0.1:${port}/memod.git#${report.release}`;
  for (const [manager, installId] of [['bun', 'I1'], ['pnpm', 'I2'], ['npm', 'I3']]) {
    const rows = []; report.managers[manager] = rows;
    const dir = consumer(f.home, 'consumer-' + manager);
    write(dir, 'package.json', JSON.stringify({ name: 'release-consumer', private: true, devDependencies: { memod: url } }, null, 2));
    const env = { ...runEnv, CI: '1', npm_config_cache: path.join(f.home, manager + '-npm-cache'), BUN_INSTALL_CACHE_DIR: path.join(f.home, manager + '-bun-cache') };
    assert.notEqual(run(dir, 'which', ['tsrs'], { env }).status, 0, 'consumer PATH has no compiler');
    if (manager === 'pnpm') {
      report.pnpm.consumerVersion = ok(run(dir, 'sfw', [pnpmBinary, '--version'], { env }));
      assert.equal(report.pnpm.consumerVersion, report.pnpm.version, 'consumer uses the stated pnpm');
    }
    const installArgs = [manager === 'pnpm' ? pnpmBinary : manager, 'install', ...(manager === 'npm' ? ['--allow-git=root'] : [])];
    const args = [...installArgs, ...(manager === 'pnpm' ? ['--store-dir', path.join(f.home, 'pnpm-store')] : [])];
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
    const badArgs = [...installArgs, '--registry=http://127.0.0.1:1', ...(manager === 'pnpm' ? ['--store-dir', path.join(f.home, 'unavailable-store'), '--fetch-timeout=3000', '--config.fetch-retries=0'] : [])];
    check(rows, 'I10', ['sfw', ...badArgs].join(' '), () => {
      const unavailable = consumer(f.home, manager + '-unavailable'); write(unavailable, 'package.json', fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const isolated = { ...env, npm_config_cache: path.join(f.home, manager + '-unavailable-npm-cache'), BUN_INSTALL_CACHE_DIR: path.join(f.home, manager + '-unavailable-bun-cache'), npm_config_fetch_retries: '0', npm_config_fetch_timeout: '3000' };
      return expectRegistryFailure(run(unavailable, 'sfw', badArgs, { env: isolated, timeout: 120000 }));
    });
    rows.push({ item: 'I7', command: 'registry-only network policy with empty caches', status: null, verdict: 'not-covered', reason: 'No egress enforcement available to this runner.' }); save();
  }
  check(report.development, 'I11', `sfw ${pnpmBinary} install --frozen-lockfile; ${pnpmBinary} build; systemd-run --user --scope -q -p MemoryMax=6G -p CPUQuota=400% ${pnpmBinary} test`, () => {
    const dev = fixture(); try {
      fs.unlinkSync(path.join(dev.dir, 'node_modules'));
      report.pnpm.developmentVersion = ok(run(dev.dir, 'sfw', [pnpmBinary, '--version'], { env: runEnv }));
      assert.equal(report.pnpm.developmentVersion, report.pnpm.version, 'development uses the stated pnpm');
      const install = expect(run(dev.dir, 'sfw', [pnpmBinary, 'install', '--frozen-lockfile'], { env: { ...runEnv, CI: '1' } }), 0);
      assert.ok(fs.existsSync(path.join(dev.dir, 'dist/main.js')), 'development prepare emits dist'); assert.match(install.stdout + install.stderr, /prepare|tsrs/);
      const build = expect(run(dev.dir, pnpmBinary, ['build'], { env: runEnv }), 0);
      const suite = expect(run(dev.dir, 'systemd-run', ['--user', '--scope', '-q', '-p', 'MemoryMax=6G', '-p', 'CPUQuota=400%', pnpmBinary, 'test'], { env: runEnv }), 0);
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
console.log(`pnpm: ${report.pnpm?.binary} (${report.pnpm?.version}); consumer=${report.pnpm?.consumerVersion}, development=${report.pnpm?.developmentVersion}`);
console.log(`Report: ${reportPath}`);
if (report.error) console.error(report.error);
process.exitCode = report.error || rows.some(r => r.verdict === 'fail') ? 1 : 0;
