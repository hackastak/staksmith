/**
 * The git side of a job: an isolated worktree, and snapshots of what changed.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function git(cwd, args, env = {}) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

/** Detached on purpose: a dry run must not leave branches behind. */
function createWorktree(repoPath, dir) {
  git(repoPath, ['fetch', '--quiet', 'origin', 'main']);
  const base = git(repoPath, ['rev-parse', 'origin/main']).trim();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(repoPath, ['worktree', 'add', '--quiet', '--detach', dir, base]);
  return base;
}

/** Hash of everything in the worktree, untracked files included. Leaves the real index alone. */
function snapshot(dir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-index-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  try {
    git(dir, ['read-tree', 'HEAD'], env);
    git(dir, ['add', '--all'], env);
    return git(dir, ['write-tree'], env).trim();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const head = dir => git(dir, ['rev-parse', 'HEAD']).trim();
const diff = (dir, base, tree) => git(dir, ['diff', '--no-ext-diff', '--no-renames', base, tree]);

/** Renames show up as delete plus add, so moving a test counts as removing it. */
function changedFiles(dir, base, tree) {
  const parts = git(dir, ['diff', '--no-renames', '--name-status', '-z', base, tree]).split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i += 2) files.push({ status: parts[i], path: parts[i + 1] });
  return files;
}

module.exports = { changedFiles, createWorktree, diff, head, snapshot };
