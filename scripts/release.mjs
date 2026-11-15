#!/usr/bin/env node
/**
 * module: [[memod-release]]
 * boundary: io
 * decided: publish packed builds on release because git installers differ on prepare (adr-0007)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

let scratch;
try {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const root = git('rev-parse', '--show-toplevel');
  process.chdir(root);
  if (git('status', '--porcelain=v1', '--untracked-files=all')) {
    throw new Error('Release requires a clean working tree, including untracked files.');
  }
  if (git('worktree', 'list', '--porcelain').split('\n').includes('branch refs/heads/release')) {
    throw new Error('Release branch is checked out in a worktree; switch it to another branch first.');
  }
  const source = git('rev-parse', 'HEAD');
  execFileSync('git', ['merge-base', '--is-ancestor', source, 'refs/heads/main']);
  const refs = git('for-each-ref', '--format=%(objectname)', 'refs/heads/release');
  const previous = refs || undefined;
  if (previous) {
    for (const commit of git('rev-list', '--first-parent', previous).split('\n')) {
      const manifest = JSON.parse(git('show', `${commit}:package.json`));
      if (manifest.memodSource === source) {
        process.stdout.write(`${commit}\n`);
        process.exit(0);
      }
    }
  }
  scratch = mkdtempSync(join(tmpdir(), 'memod-release-'));
  process.stderr.write(`Release scratch: ${scratch}\n`);
  const build = join(scratch, 'source');
  mkdirSync(build);
  const archive = join(scratch, 'source.tar');
  execFileSync('git', ['archive', '--format=tar', '--output', archive, source], {
    stdio: ['ignore', 2, 2],
  });
  execFileSync('tar', ['-xf', archive, '-C', build], { stdio: ['ignore', 2, 2] });
  symlinkSync(resolve(root, 'node_modules'), join(build, 'node_modules'), 'dir');
  const run = (command, args, cwd) => execFileSync(command, args, {
    cwd, stdio: ['ignore', 2, 2],
  });
  // pnpm pack runs prepare and uses its own package file selection.
  run('pnpm', ['pack', '--out', join(scratch, 'package.tgz')], build);
  run('tar', ['-xf', join(scratch, 'package.tgz'), '-C', scratch], scratch);
  const packed = join(scratch, 'package');
  const manifestPath = join(packed, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  delete manifest.scripts;
  delete manifest.devDependencies;
  manifest.memodSource = source;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const env = {
    ...process.env,
    GIT_DIR: git('rev-parse', '--absolute-git-dir'),
    GIT_WORK_TREE: packed,
    GIT_INDEX_FILE: join(scratch, 'index'),
  };
  const stage = (...args) => execFileSync('git', args, { cwd: packed, env, encoding: 'utf8' }).trim();
  stage('add', '--all', '--force', '--', '.');
  const tree = stage('write-tree');
  const parents = previous ? ['-p', previous] : [];
  const commit = git('commit-tree', tree, ...parents, '-m', `Release ${manifest.version} from ${source}`);
  // Compare-and-swap refuses a concurrent publisher without losing its commit.
  git('update-ref', 'refs/heads/release', commit, previous ?? '0'.repeat(source.length));
  process.stdout.write(`${commit}\n`);
} catch (error) {
  process.stderr.write(`Release failed: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (scratch) rmSync(scratch, { recursive: true });
}
