#!/usr/bin/env node
/**
 * Install the commit scan as a repo's `pre-commit` hook.
 *
 * Usage: node scripts/commit-scan/install.js [repo]
 *
 * A hook that is already there keeps working: it moves to `pre-commit.local` and
 * runs first, so the scan also sees anything it stages. Safe to run again, which
 * also updates the hook if this folder has moved.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { loadBlocklist } = require('./private-info');

const SCAN = path.join(__dirname, 'scan.js');
const MARKER = '# staksmith commit-scan';
const shellQuote = value => `'${value.replace(/'/g, `'\\''`)}'`;

function hookScript(scan) {
  return `#!/bin/sh
${MARKER}: installed by scripts/commit-scan/install.js, edits here are overwritten.
previous="$(dirname "$0")/pre-commit.local"
if [ -x "$previous" ]; then
  "$previous" "$@" || exit $?
fi
scan=${shellQuote(scan)}
if [ ! -f "$scan" ]; then
  echo "[commit-scan] BLOCKED: the scan script has moved. Run its install.js again." >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[commit-scan] BLOCKED: node is not on the PATH." >&2
  exit 1
fi
exec node "$scan" staged
`;
}

function rev(repo, ...args) {
  const result = spawnSync('git', ['rev-parse', ...args], { cwd: repo, encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`${repo} is not a git repo`);
  return path.resolve(repo, result.stdout.replace(/\r?\n$/, ''));
}

function install(repo) {
  const hooks = rev(repo, '--git-path', 'hooks');
  if (hooks !== path.join(rev(repo, '--git-common-dir'), 'hooks')) {
    // Husky and similar tools own that folder, and may commit it or rewrite it.
    throw new Error(`this repo keeps its hooks in ${hooks} (core.hooksPath). Add this line to its own pre-commit hook instead:\n  node ${shellQuote(SCAN)} staged`);
  }
  fs.mkdirSync(hooks, { recursive: true });
  const hook = path.join(hooks, 'pre-commit');
  const previous = path.join(hooks, 'pre-commit.local');
  // lstat, so a broken symlink still counts as a hook.
  const exists = file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  const isOurs = exists(hook) && fs.existsSync(hook) && fs.readFileSync(hook, 'utf8').includes(MARKER);
  if (exists(hook) && !isOurs) {
    if (exists(previous)) throw new Error(`both ${hook} and ${previous} exist. Merge them into one, then run this again`);
    fs.renameSync(hook, previous);
  }
  fs.writeFileSync(hook, hookScript(SCAN));
  fs.chmodSync(hook, 0o755);
  return { hook, keptPrevious: exists(previous) };
}

function main([repo = process.cwd(), ...rest]) {
  if (rest.length > 0 || repo.startsWith('-')) {
    console.error('usage: install.js [repo]');
    return 2;
  }
  try {
    const { hook, keptPrevious } = install(path.resolve(repo));
    console.log(`Installed ${hook}`);
    if (keptPrevious) console.log('The existing hook is now pre-commit.local and runs first.');
  } catch (error) {
    console.error(`[commit-scan] not installed: ${error.message}`);
    return 1;
  }
  if (spawnSync('gitleaks', ['version']).status !== 0) console.warn('Commits are blocked until gitleaks is installed.');
  try {
    loadBlocklist();
  } catch (error) {
    console.warn(`Commits are blocked for now: ${error.message}`);
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
