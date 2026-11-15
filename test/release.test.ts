/**
 * Audit of docs/release-failures.md and ADR 0007. Each R1–R15 and H1–H10
 * maps to its identically prefixed test below; variants stay in that test.
 * H8 records the actual environment and varies git attributes; changing OS,
 * Node, pnpm, tsrs and dependency versions is NOT covered in this offline suite.
 * H6 compares a tracked executable bin with that same source path; H5 checks
 * generated dist/main.js against pack, which normalizes a bin's executable bit.
 * All other release items covered. Consumer items belong to release-install/run.mjs.
 * R15 was added to the failure list after the brief's R1–R14 range.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { it } from 'node:test';
import { fixture, git, write, commit, release, success, refuse, snapshot, manifest, changeManifest, tree, entries, run, ok, intercept, files, hash } from './release-support.mjs';

function test(id: string, name: string, body: (f: ReturnType<typeof fixture>) => void) {
  it(`${id} ${name}`, () => { const f = fixture(); try { body(f); } finally { f.cleanup(); } });
}
const noBuild = (stderr: string) => assert.doesNotMatch(stderr, /Release scratch:/, 'refuse before allocating or building');

test('R1', 'unstaged tracked change refuses before build', f => {
  fs.appendFileSync(path.join(f.dir, 'README.md'), '\nChanged\n'); const before = snapshot(f); const r = release(f); refuse(f, before, r, /clean|dirty/i); noBuild(r.stderr);
});
test('R2', 'staged edit and staged deletion refuse before build', f => {
  for (const kind of ['edit', 'delete']) {
    if (kind === 'edit') fs.appendFileSync(path.join(f.dir, 'README.md'), '\nChanged\n');
    else git(f.dir, 'rm', 'README.md');
    git(f.dir, 'add', '-A'); const before = snapshot(f); const r = release(f); refuse(f, before, r, /clean|dirty/i); noBuild(r.stderr);
    commit(f);
  }
});
test('R3', 'untracked root and nested files refuse before build', f => {
  for (const name of ['untracked.txt', 'nested/untracked.txt']) {
    write(f.dir, name, 'untracked'); const before = snapshot(f); const r = release(f); refuse(f, before, r, /clean|dirty/i); noBuild(r.stderr); commit(f);
  }
});
test('R4', 'ignored dependency tree and dist allow release', f => {
  write(f.dir, 'dist/ignored.txt', 'old'); const before = snapshot(f); success(f); assert.deepEqual({ ...snapshot(f), refs: before.refs }, before, 'source checkout and index unchanged');
});
test('R5', 'source outside main history refuses before build', f => {
  git(f.dir, 'checkout', '-qb', 'unmerged'); write(f.dir, 'branch.txt', 'new'); commit(f); const before = snapshot(f); const r = release(f); refuse(f, before, r, /merge-base|ancestor|main/i); noBuild(r.stderr);
});
test('R6', 'absent local main cannot use remote main', f => {
  git(f.dir, 'fetch', '-q', '.', 'main:refs/remotes/origin/main');
  git(f.dir, 'checkout', '-q', 'release-branch'); git(f.dir, 'branch', '-d', 'main'); const before = snapshot(f); const r = release(f); refuse(f, before, r, /main/i); noBuild(r.stderr);
});
test('R7', 'detached historical source is the released source', f => {
  const old = git(f.dir, 'rev-parse', 'HEAD'); write(f.dir, 'new.txt', 'later'); commit(f); git(f.dir, 'checkout', '-q', '--detach', old); const id = success(f); assert.equal(manifest(f, id).memodSource, old);
});
test('R8', 'failed build and missing tools never publish or create commits', f => {
  const empty = fixture(); try { changeManifest(empty, m => { m.scripts.prepare = 'node -e \"process.exit(41)\"'; }); const before = snapshot(empty); refuse(empty, before, release(empty), /41|failed/i); assert.equal(run(empty.dir, 'git', ['rev-parse', '--verify', 'release']).status, 128); } finally { empty.cleanup(); }
  const previous = success(f);
  for (const command of ['node -e "process.exit(41)"', 'compiler-that-does-not-exist']) {
    changeManifest(f, m => { m.scripts.prepare = command; }); const before = snapshot(f); const commits = git(f.dir, 'cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectname)').split('\n').filter(s => s.startsWith('commit '));
    refuse(f, before, release(f), /41|compiler|failed|not found/i); assert.equal(git(f.dir, 'rev-parse', 'release'), previous);
    assert.deepEqual(git(f.dir, 'cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectname)').split('\n').filter(s => s.startsWith('commit ')), commits, 'failed build makes no commit');
  }
  intercept(f, 'pnpm', 'process.stderr.write("pnpm absent\\n"); process.exit(127);'); const before = snapshot(f); refuse(f, before, release(f), /pnpm/);
});
test('R9', 'pack extraction manifest staging and commit failures preserve state', f => {
  success(f); write(f.dir, 'new.txt', 'new'); commit(f);
  for (const fault of ['pack', 'extract', 'manifest', 'stage', 'commit']) {
    const g = fixture(); try {
      success(g); write(g.dir, 'new.txt', 'new'); commit(g);
      if (fault === 'pack') intercept(g, 'pnpm', 'process.stderr.write("pack fault\\n"); process.exit(42);');
      if (fault === 'extract') intercept(g, 'tar', 'if(args.some(x=>x.endsWith("package.tgz"))){process.stderr.write("extract fault\\n"); process.exit(42);}');
      if (fault === 'manifest') intercept(g, 'tar', 'if(args.some(x=>x.endsWith("package.tgz"))){const r=call(); if(r.status)process.exit(r.status); fs.writeFileSync(path.join(process.cwd(),"package/package.json"),"{"); process.exit(0);}');
      if (fault === 'stage' || fault === 'commit') intercept(g, 'git', `if(args[0]===${JSON.stringify(fault === 'stage' ? 'add' : 'commit-tree')}){process.stderr.write(${JSON.stringify(fault + ' fault\n')});process.exit(42);}`);
      const before = snapshot(g); refuse(g, before, release(g), /fault|JSON|parse|position|property/i);
    } finally { g.cleanup(); }
  }
});
test('R10', 'missing author identity refuses at commit creation', f => {
  git(f.dir, 'config', '--unset', 'user.name'); git(f.dir, 'config', '--unset', 'user.email');
  f.env = { ...f.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_NAME: '', GIT_COMMITTER_EMAIL: '' };
  const before = snapshot(f); refuse(f, before, release(f), /identity|name|email/i);
});
test('R11', 'outside repository prints git error', f => {
  const r = run(f.home, process.execPath, [path.join(f.dir, 'scripts/release.mjs')], { env: f.env }); assert.notEqual(r.status, 0); assert.equal(r.stdout, ''); assert.match(r.stderr, /not a git repository/i);
});
test('R12', 'stale local dist cannot enter release', f => {
  write(f.dir, 'dist/stale-secret.js', 'stale'); const id = success(f); assert.equal(entries(f, id).some(e => e.name === 'dist/stale-secret.js'), false, 'stale dist is absent'); assert.equal(fs.readFileSync(path.join(f.dir, 'dist/stale-secret.js'), 'utf8'), 'stale');
});
test('R13', 'subfolder selects repository root', f => {
  const source = git(f.dir, 'rev-parse', 'HEAD'); const id = success(f, release(f, path.join(f.dir, 'src'))); assert.equal(manifest(f, id).memodSource, source); assert.ok(entries(f, id).some(e => e.name === 'dist/main.js'));
});
test('R14', 'source archive larger than child output buffer succeeds', f => {
  fs.writeFileSync(path.join(f.dir, 'large.bin'), randomBytes(2 * 1024 * 1024)); commit(f); success(f);
});
test('R15', 'cleanup on success build failure and pack failure preserves siblings', f => {
  const sibling = path.join(f.tmp, 'memod-release-unrelated'); fs.mkdirSync(sibling); f.existingScratch.push(path.basename(sibling)); write(sibling, 'keep', 'keep');
  success(f); changeManifest(f, m => { m.scripts.prepare = 'node -e "process.exit(41)"'; }); let before = snapshot(f); refuse(f, before, release(f), /41|failed/i);
  intercept(f, 'pnpm', 'process.stderr.write("pack fault\\n");process.exit(42);'); before = snapshot(f); refuse(f, before, release(f), /pack fault/);
  assert.equal(fs.readFileSync(path.join(sibling, 'keep'), 'utf8'), 'keep');
});
test('H1', 'first release is parentless and message names version and source', f => {
  const source = git(f.dir, 'rev-parse', 'HEAD'); const id = success(f); assert.equal(git(f.dir, 'rev-list', '--parents', '-n1', id), id, 'first release has no parents');
  const message = git(f.dir, 'show', '-s', '--format=%B', id); assert.ok(message.includes(source)); assert.ok(message.includes(manifest(f, source).version)); assert.equal(git(f.dir, 'rev-parse', 'release'), id);
});
test('H2', 'new source has exactly previous release as parent', f => {
  const first = success(f); const firstTree = tree(f, first); write(f.dir, 'new.txt', 'second'); const source = commit(f); const second = success(f); assert.equal(git(f.dir, 'rev-list', '--parents', '-n1', second), `${second} ${first}`, 'previous release is sole parent'); assert.equal(manifest(f, second).memodSource, source, 'new release identifies the new source'); assert.equal(tree(f, first), firstTree);
});
test('H3', 'repeat returns same id without building allocating or committing', f => {
  const first = success(f); const before = snapshot(f); const objects = git(f.dir, 'count-objects', '-v'); const r = release(f); assert.equal(success(f, r), first, 'repeat returns original id'); assert.deepEqual(snapshot(f), before); assert.equal(git(f.dir, 'count-objects', '-v'), objects, 'repeat writes no objects'); noBuild(r.stderr);
});
test('H4', 'historical repeat leaves newer release at tip', f => {
  const source = git(f.dir, 'rev-parse', 'HEAD'); const first = success(f); write(f.dir, 'new.txt', 'second'); commit(f); const second = success(f); git(f.dir, 'checkout', '-q', '--detach', source); const before = snapshot(f); assert.equal(success(f), first); assert.equal(git(f.dir, 'rev-parse', 'release'), second); assert.deepEqual(snapshot(f), before);
});
test('H5', 'release equals fresh pack paths bytes and executable modes', f => {
  write(f.dir, 'LICENSE', 'Test license\n'); commit(f); const source = git(f.dir, 'rev-parse', 'HEAD'); const id = success(f);
  const fresh = path.join(f.home, 'fresh'); fs.mkdirSync(fresh); git(f.dir, 'archive', '--format=tar', '--output', path.join(f.home, 'fresh.tar'), source); ok(run(f.home, 'tar', ['-xf', 'fresh.tar', '-C', fresh])); fs.symlinkSync(path.join(f.dir, 'node_modules'), path.join(fresh, 'node_modules'));
  ok(run(fresh, 'pnpm', ['pack', '--out', path.join(f.home, 'fresh.tgz')])); const extracted = path.join(f.home, 'unpack'); fs.mkdirSync(extracted); ok(run(f.home, 'tar', ['-xf', 'fresh.tgz', '-C', extracted]));
  const packed = path.join(extracted, 'package'); const expected = files(packed).filter(e => e.name !== 'package.json').sort((a,b) => a.name.localeCompare(b.name));
  const actual = entries(f, id).filter(e => e.name !== 'package.json').map(e => ({ ...e, hash: '' }));
  // git show is binary: do not trim trailing bytes when comparing packed files.
  for (const e of actual) { const r = run(f.dir, 'git', ['show', `${id}:${e.name}`], { encoding: 'buffer' }); assert.equal(r.status, 0); e.hash = hash(r.stdout); }
  assert.deepEqual(actual.sort((a,b) => a.name.localeCompare(b.name)), expected, 'packed paths bytes and modes'); assert.ok(actual.some(e => e.name === 'README.md')); assert.ok(actual.some(e => e.name === 'LICENSE'));
  const expectedManifest = JSON.parse(fs.readFileSync(path.join(packed, 'package.json'), 'utf8')); delete expectedManifest.scripts; delete expectedManifest.devDependencies; expectedManifest.memodSource = source;
  assert.equal(run(f.dir, 'git', ['show', `${id}:package.json`]).stdout, JSON.stringify(expectedManifest, null, 2) + '\n', 'packed manifest has exactly the documented changes');
});
test('H6', 'manifest is consumer ready and preserves runtime fields and bin', f => {
  write(f.dir, 'bin/command.mjs', '#!/usr/bin/env node\nconsole.log(\"executable source bin\");\n'); fs.chmodSync(path.join(f.dir, 'bin/command.mjs'), 0o755);
  changeManifest(f, m => { m.bin.memod = 'bin/command.mjs'; m.files.push('bin'); });
  const source = git(f.dir, 'rev-parse', 'HEAD'); const original = manifest(f, source); const id = success(f); const m = manifest(f, id);
  assert.equal('scripts' in m, false, 'release has no scripts'); assert.equal('devDependencies' in m, false, 'release has no devDependencies'); assert.equal(m.memodSource, source, 'memodSource is source commit');
  for (const field of ['name', 'version', 'bin', 'files', 'engines', 'dependencies', 'type']) assert.deepEqual(m[field], original[field], `preserved ${field}`);
  const bin = entries(f, id).find(e => e.name === original.bin.memod); assert.ok(bin, 'bin target exists'); const sourceMode = git(f.dir, 'ls-tree', source, original.bin.memod).split(' ')[0]; assert.equal(bin.mode, sourceMode, 'bin retains source executable bit');
});
test('H7', 'independent builds retain tree across dates parents and stale output', f => {
  const old = success(f); write(f.dir, 'new.txt', 'new'); const source = commit(f); const a = success(f);
  const g = fixture(); try { git(g.dir, 'fetch', '-q', f.dir, 'main'); git(g.dir, 'checkout', '-q', '-B', 'main', source); write(g.dir, 'dist/stale.js', 'old'); g.env.GIT_AUTHOR_DATE = '2001-01-01T00:00:00Z'; g.env.GIT_COMMITTER_DATE = '2001-01-01T00:00:00Z'; const b = success(g); assert.equal(tree(f, a), tree(g, b), 'same source and dependencies give same tree'); assert.notEqual(a, b); assert.equal(git(f.dir, 'rev-parse', `${a}^`), old); } finally { g.cleanup(); }
});
test('H8', 'record environment and compare tree after pack attributes change', f => {
  const versions = { node: process.version, pnpm: ok(run(f.dir, 'pnpm', ['--version'])), tsrs: ok(run(f.dir, path.join(f.dir, 'node_modules/.bin/tsrs'), ['--version'])), os: process.platform + '-' + process.arch + '-' + os.release(), git: ok(run(f.dir, 'git', ['--version'])), installedParser: JSON.parse(fs.readFileSync(path.join(f.dir, 'node_modules/oxc-parser/package.json'), 'utf8')).version, dependencies: manifest(f, 'HEAD').dependencies, lock: hash(fs.readFileSync(path.join(f.dir, 'pnpm-lock.yaml'))) };
  const a = success(f); const g = fixture(); try { const attributes = path.join(g.home, 'attributes'); fs.writeFileSync(attributes, 'README.md export-ignore\n'); git(g.dir, 'config', 'core.attributesFile', attributes); const b = success(g); assert.notEqual(tree(f, a), tree(g, b), 'global git attributes can change packed tree'); console.log('H8 environment ' + JSON.stringify({ ...versions, trees: [tree(f,a), tree(g,b)] })); } finally { g.cleanup(); }
});
test('H9', 'concurrent publisher wins compare and swap', f => {
  const previous = success(f); write(f.dir, 'new.txt', 'new'); commit(f); const marker = path.join(f.home, 'publisher');
  intercept(f, 'git', `if(args[0]==='update-ref'&&args[1]==='refs/heads/release'){const t=spawnSync(real,['rev-parse',${JSON.stringify(previous + '^{tree}')}],{encoding:'utf8'}).stdout.trim();const id=spawnSync(real,['commit-tree',t,'-p',${JSON.stringify(previous)},'-m','Concurrent publisher'],{encoding:'utf8'}).stdout.trim();const r=spawnSync(real,['update-ref','refs/heads/release',id,${JSON.stringify(previous)}]);if(r.status)process.exit(r.status);fs.writeFileSync(${JSON.stringify(marker)},id);}`);
  const before = snapshot(f); const r = release(f); assert.notEqual(r.status, 0, 'concurrent publication must refuse'); assert.equal(r.stdout, ''); assert.match(r.stderr, /lock|expected|update-ref/i); const other = fs.readFileSync(marker, 'utf8'); assert.equal(git(f.dir, 'rev-parse', 'release'), other, 'concurrent commit remains tip'); assert.deepEqual({ ...snapshot(f), refs: before.refs }, before);
});
test('H10', 'release checked out in another worktree refuses before write', f => {
  success(f); const worktree = path.join(f.home, 'worktree'); git(f.dir, 'worktree', 'add', '-q', worktree, 'release'); write(f.dir, 'new.txt', 'new'); commit(f); const before = snapshot(f); const otherBefore = git(worktree, 'status', '--porcelain'); const r = release(f); refuse(f, before, r, /worktree|checked out/i); noBuild(r.stderr); assert.equal(git(worktree, 'status', '--porcelain'), otherBefore);
});
