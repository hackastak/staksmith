/**
 * The git side of a job: isolated worktrees, and snapshots of what changed.
 *
 * The worktrees belong to a repo made for the job, which holds only main's history.
 * Agent-written code can read all of it and the gate has internet access, so the
 * user's own repo, with its unpushed branches, stashes and config, stays out of reach.
 *
 * An agent can write anything in its worktree, including the `.git` file that
 * says where the repo is. Every command here names the git directory itself, so
 * a planted one, with its own config and hooks, is never used. Hooks are off too:
 * a relative core.hooksPath, as Husky sets, would run ones the agent wrote. A
 * worktree swapped for a link is refused, or git would read whatever it points at.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { assertInPlace } = require('./sandbox');
const { removeTree } = require('./store');

const SUBMODULE = '160000';
const NESTED_COMMIT = '1'.padStart(40, '0');

function run(args, env = {}) {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`git failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

function git({ dir, gitDir }, args, env) {
  assertInPlace(dir);
  return run(['-C', dir, `--git-dir=${gitDir}`, `--work-tree=${dir}`, ...args], env);
}
const commonDir = repoPath => path.resolve(repoPath, run(['-C', repoPath, 'rev-parse', '--git-common-dir']).trim());

/** Look a worktree up from the repo's side. Null when it isn't registered. */
function findWorktree(repoPath, dir) {
  const root = path.join(commonDir(repoPath), 'worktrees');
  const names = fs.existsSync(root) ? fs.readdirSync(root) : [];
  const gitDir = names.map(name => path.join(root, name)).find(candidate => {
    const pointer = path.join(candidate, 'gitdir');
    return fs.existsSync(pointer) && path.dirname(fs.readFileSync(pointer, 'utf8').trim()) === dir;
  });
  return gitDir ? { dir, gitDir } : null;
}

/** Fetch main, and copy its history into a new bare repo at `source`. Returns main's commit. */
function createSource(repoPath, source) {
  run(['-C', repoPath, 'fetch', '--quiet', 'origin', 'main']);
  run(['init', '--quiet', '--bare', '--template=', '--initial-branch=main', source]);
  // Tags that point into main come along, for builds that run `git describe`.
  run(['-C', source, 'fetch', '--quiet', '--no-auto-maintenance', commonDir(repoPath), '+refs/remotes/origin/main:refs/heads/main']);
  return run(['-C', source, 'rev-parse', 'main']).trim();
}

/**
 * Check out `base`, or a snapshot taken on top of it. Always detached: a dry
 * run must not leave branches behind.
 */
function createWorktree(repoPath, dir, base, tree) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const real = path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir));
  run(['-C', repoPath, 'worktree', 'add', '--quiet', '--detach', real, base]);
  const workspace = findWorktree(repoPath, real);
  if (tree) git(workspace, ['read-tree', '--reset', '-u', tree]);
  return workspace;
}

/** Done by hand because `git worktree remove` refuses when an agent has touched the `.git` file. */
function removeWorktree({ dir, gitDir }) {
  removeTree(dir);
  fs.rmSync(gitDir, { recursive: true, force: true });
}

/**
 * Hash of every file git doesn't ignore, untracked ones included. Leaves the real index alone.
 * A new nested repo is recorded with a placeholder commit, since git refuses to add one that has none.
 */
function snapshot(workspace) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-index-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  try {
    git(workspace, ['read-tree', 'HEAD'], env);
    // Git lists a nested repo as a folder, and everything else as files.
    const nested = git(workspace, ['ls-files', '--others', '--exclude-standard', '-z'], env)
      .split('\0').filter(name => name.endsWith('/')).map(name => name.slice(0, -1));
    git(workspace, ['add', '--all', '--', '.', ...nested.map(name => `:(exclude,literal)${name}`)], env);
    for (const name of nested) git(workspace, ['update-index', '--add', '--cacheinfo', SUBMODULE, NESTED_COMMIT, name], env);
    return git(workspace, ['write-tree'], env).trim();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const head = workspace => git(workspace, ['rev-parse', 'HEAD']).trim();
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
/** For reading. Binary files are only named. */
const diff = (workspace, base, tree) => git(workspace, [...DIFF, base, tree]);
/** For saving. Holds binary files too, so `git apply` can recreate the whole change. */
const patch = (workspace, base, tree) => git(workspace, [...DIFF, '--binary', base, tree]);

/**
 * Renames show up as delete plus add, so moving a test counts as removing it.
 * `nested` marks a repo inside the repo, whose files a diff doesn't show.
 */
function changedFiles(workspace, base, tree) {
  const parts = git(workspace, ['diff', '--raw', '--no-renames', '-z', base, tree]).split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [, mode, , , status] = parts[i].split(' ');
    files.push({ status, path: parts[i + 1], ...(mode === SUBMODULE && { nested: true }) });
  }
  return files;
}

module.exports = { changedFiles, commonDir, createSource, createWorktree, diff, findWorktree, head, patch, removeWorktree, snapshot };
