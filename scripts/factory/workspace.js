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
 * `addsOnly` marks a changed file whose old lines all survive, in the same mode.
 */
function changedFiles(workspace, base, tree) {
  const parts = git(workspace, ['diff', '--raw', '--no-renames', '-z', base, tree]).split('\0').filter(Boolean);
  // Binary files count as "-", which never counts as adding only.
  const deleted = new Map();
  for (const entry of git(workspace, ['diff', '--numstat', '--no-renames', '-z', base, tree]).split('\0').filter(Boolean)) {
    const [, removed, file] = /^(?:\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(entry) || [];
    if (file !== undefined) deleted.set(file, removed);
  }
  const files = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [oldMode, mode, , , status] = parts[i].split(' ');
    const file = parts[i + 1];
    const addsOnly = status === 'M' && oldMode.slice(1) === mode && deleted.get(file) === '0';
    files.push({ status, path: file, ...(mode === SUBMODULE && { nested: true }), ...(addsOnly && { addsOnly: true }) });
  }
  return files;
}

/** Record `tree` as one commit on top of `base`, in the job's own repo. `identity` is the user's name and email. */
function commitTree(source, base, tree, message, identity) {
  const env = {
    GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email
  };
  return run([`--git-dir=${source}`, 'commit-tree', tree, '-p', base, '-m', message], env).trim();
}

/** Move a branch in the job's own repo, so its commits can be listed and pushed by name. */
const setBranch = (source, branch, commit) => run([`--git-dir=${source}`, 'update-ref', `refs/heads/${branch}`, commit]);

/** The name and email the user commits with in this repo. */
function identity(repoPath) {
  const get = key => run(['-C', repoPath, 'config', '--get', key]).trim();
  return { name: get('user.name'), email: get('user.email') };
}

/** Branch names on the user's remote that start with `prefix`. */
function remoteBranches(repoPath, prefix) {
  return run(['-C', repoPath, 'ls-remote', '--heads', 'origin', `refs/heads/${prefix}*`])
    .split('\n').filter(Boolean).map(line => line.split('\t')[1].replace(/^refs\/heads\//, ''));
}

/**
 * Push one commit from the job's own repo to a new branch on the user's remote.
 * Never forced: git refuses when the branch exists and isn't an ancestor, and the
 * caller checks it doesn't exist first.
 */
function pushBranch(repoPath, source, branch) {
  const url = run(['-C', repoPath, 'remote', 'get-url', '--push', 'origin']).trim();
  run([`--git-dir=${source}`, 'push', '--quiet', url, `refs/heads/${branch}:refs/heads/${branch}`]);
}

module.exports = { changedFiles, commitTree, commonDir, createSource, createWorktree, diff, findWorktree, head, identity, patch, pushBranch, remoteBranches, removeWorktree, setBranch, snapshot };
