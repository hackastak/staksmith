#!/usr/bin/env node
/**
 * commit-scan - look for secrets and private information before they are committed.
 *
 * Usage:
 *   node scripts/commit-scan/scan.js staged          what `git commit` would record
 *   node scripts/commit-scan/scan.js text <file|->   a commit message or PR text
 *
 * Findings name the file, line and rule, never the value. Anything that stops the
 * scan from finishing is an error, so a broken setup can't pass as a clean result.
 *
 * Known false positives go in `.commit-scan.json` at the root of the repo. It is
 * read from the index, so an exception is always part of what gets reviewed.
 *
 * Exit codes: 0 clean, 1 findings, 2 could not scan.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { matchesGlob } = require('../lib/match-glob');
const { findPrivate, loadBlocklist } = require('./private-info');

const ALLOWLIST = '.commit-scan.json';
const PRIVATE_RULES = ['email', 'home-path', 'internal-host'];
const LEAKS_FOUND = 3;
const GUESS_RULE = 'generic-api-key';
const SUBMODULE = '160000';

function git(args, { cwd, input } = {}) {
  const result = spawnSync('git', args, { cwd, input, maxBuffer: Infinity });
  if (result.error || result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr.toString().trim()}`);
  return result.stdout;
}

/** Added line numbers per file section of a zero-context patch. */
function addedLines(patch) {
  const sections = [];
  for (const line of patch.toString('latin1').split('\n')) {
    if (line.startsWith('diff --git ')) sections.push(new Set());
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    const [start, count] = [Number(hunk[1]), Number(hunk[2] ?? 1)];
    for (let i = 0; i < count; i++) sections[sections.length - 1].add(start + i);
  }
  return sections;
}

/** Contents of git objects, in order. */
function readBlobs(shas, cwd) {
  if (shas.length === 0) return [];
  const output = git(['cat-file', '--batch'], { cwd, input: `${shas.join('\n')}\n` });
  let offset = 0;
  return shas.map(sha => {
    const end = output.indexOf('\n', offset);
    const [name, type, size] = output.toString('utf8', offset, end).split(' ');
    if (name !== sha || type !== 'blob') throw new Error(`cannot read staged object ${sha}`);
    const start = end + 1;
    offset = start + Number(size) + 1;
    return output.subarray(start, start + Number(size));
  });
}

/** Files that differ between a commit (HEAD by default) and the index, with their added line numbers. */
function changedFiles(cwd, commit = []) {
  // Explicit flags, because a user's git config can change this output, and --text
  // because a .gitattributes entry could otherwise hide a file's lines.
  const base = ['diff', '--cached', '-M', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--submodule=short', '--ignore-submodules=none'];
  const fields = git([...base, '--raw', '--no-abbrev', '-z', ...commit], { cwd }).toString('utf8').split('\0');
  const sections = addedLines(git([...base, '-p', '-U0', '--inter-hunk-context=0', '--text', ...commit], { cwd }));

  const files = [];
  let section = 0;
  for (let i = 0; fields[i]; ) {
    const [, mode, , sha, status] = fields[i++].slice(1).split(' ');
    const kind = status[0];
    const from = fields[i++];
    const file = kind === 'R' || kind === 'C' ? fields[i++] : from;
    if (kind === 'U') throw new Error('there are unresolved merge conflicts');
    // A change of type, such as file to symlink, is shown as a deletion and an addition.
    if (kind === 'T') section++;
    const added = sections[section++];
    if (kind !== 'D' && mode !== SUBMODULE) files.push({ path: file, sha, added, isNewPath: 'ARC'.includes(kind) });
  }
  if (section !== sections.length || files.some(file => !file.added)) throw new Error('could not match the staged files to their changes');
  return files;
}

/** The other sides of a merge that is being committed. */
function mergeHeads(cwd) {
  const file = path.resolve(cwd, git(['rev-parse', '--git-path', 'MERGE_HEAD'], { cwd }).toString('utf8').replace(/\r?\n$/, ''));
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

/**
 * Files the commit adds or changes, with their staged content and added line
 * numbers. In a merge, only what is new compared with every parent counts.
 */
function stagedFiles(cwd) {
  let files = changedFiles(cwd);
  for (const parent of mergeHeads(cwd)) {
    const other = new Map(changedFiles(cwd, [parent]).map(file => [file.path, file]));
    files = files.filter(file => other.has(file.path)).map(file => {
      const { added, isNewPath } = other.get(file.path);
      return { ...file, added: new Set([...file.added].filter(line => added.has(line))), isNewPath: file.isNewPath && isNewPath };
    });
  }

  const blobs = readBlobs(files.map(file => file.sha), cwd);
  return files.map((file, i) => ({ ...file, content: blobs[i] }));
}

/** Exceptions from the staged allowlist. An invalid one is an error, not an empty list. */
function loadAllowlist(cwd) {
  if (spawnSync('git', ['rev-parse', '--git-dir'], { cwd }).status !== 0) return [];
  if (git(['ls-files', '--cached', '--full-name', '--', `:(top)${ALLOWLIST}`], { cwd }).length === 0) return [];
  let entries;
  try {
    entries = JSON.parse(git(['show', `:${ALLOWLIST}`], { cwd }).toString('utf8')).allow;
  } catch (error) {
    throw new Error(`cannot read the staged ${ALLOWLIST}: ${error.message}`);
  }
  if (!Array.isArray(entries)) throw new Error(`${ALLOWLIST} needs an "allow" list`);
  const isText = value => typeof value === 'string' && value.trim() !== '';
  entries.forEach((entry, i) => {
    const fail = message => { throw new Error(`${ALLOWLIST} entry ${i + 1} ${message}`); };
    if (entry === null || typeof entry !== 'object') fail('must be an object');
    const unknown = Object.keys(entry).find(key => !['rule', 'path', 'value', 'reason'].includes(key));
    if (unknown) fail(`has an unknown field "${unknown}"`);
    if (!isText(entry.rule) || !isText(entry.reason)) fail('needs a "rule" and a "reason"');
    if (entry.path === undefined && entry.value === undefined) fail('needs a "path" or a "value"');
    for (const key of ['path', 'value']) if (entry[key] !== undefined && !isText(entry[key])) fail(`has an invalid "${key}"`);
    // This file is public, so it can't be where a secret or blocked term is spelled out.
    if (entry.value !== undefined && !PRIVATE_RULES.includes(entry.rule)) fail(`can only use "value" with ${PRIVATE_RULES.join(', ')}. Use "path" instead`);
  });
  return entries;
}

function isAllowed(finding, allowlist) {
  return allowlist.some(({ rule, path: glob, value }) =>
    rule === finding.rule &&
    (glob === undefined || (finding.path !== null && matchesGlob(finding.path, glob))) &&
    (value === undefined || (finding.value !== undefined && matchesGlob(finding.value.replace(/\//g, '\0'), value.replace(/\//g, '\0')))));
}

/**
 * Run gitleaks over copies of the files. Scanning the repo itself would let an
 * unstaged .gitleaks.toml or an inline `gitleaks:allow` comment turn rules off.
 *
 * Each file is copied twice. Some rules need the real name, but gitleaks also
 * skips many files without saying so. It goes by name, such as lockfiles and
 * .svg, and by first bytes, such as SQLite and PDF. So the second copy has a
 * plain name and starts with an empty line. There its generic rule is left out,
 * because it mistakes the hashes in files like go.sum for keys.
 */
function findSecrets(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-scan-'));
  try {
    const source = path.join(root, 'files');
    fs.mkdirSync(path.join(source, 'plain'), { recursive: true });
    files.forEach((file, i) => {
      // One folder each, as names that differ only in case would collide on macOS.
      const copy = path.join(source, 'named', String(i), file.path);
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.writeFileSync(copy, file.content, { mode: 0o600 });
      fs.writeFileSync(path.join(source, 'plain', `${i}.txt`), Buffer.concat([Buffer.from('\n'), file.content]), { mode: 0o600 });
    });
    const config = path.join(root, 'config.toml');
    const report = path.join(root, 'report.json');
    fs.writeFileSync(config, '[extend]\nuseDefault = true\n');
    const result = spawnSync('gitleaks', [
      'dir', '.', '--config', config, '--gitleaks-ignore-path', root, '--ignore-gitleaks-allow', '--redact', '--no-banner',
      '--log-level', 'error', '--exit-code', String(LEAKS_FOUND), '--report-format', 'json', '--report-path', report
    ], { cwd: source, encoding: 'utf8', maxBuffer: Infinity });
    if (result.error?.code === 'ENOENT') throw new Error('gitleaks is not installed. See https://github.com/gitleaks/gitleaks#installing');
    if (result.error || ![0, LEAKS_FOUND].includes(result.status)) {
      throw new Error(`gitleaks failed: ${(result.error?.message || result.stderr || `exit ${result.status}`).trim()}`);
    }
    // With exit 0 an error in the log means some file was skipped.
    if (result.stderr.trim()) throw new Error(`gitleaks reported a problem: ${result.stderr.trim()}`);
    const leaks = JSON.parse(fs.readFileSync(report, 'utf8'));
    if (result.status === LEAKS_FOUND && leaks.length === 0) throw new Error('gitleaks found secrets but did not report them');
    return leaks.flatMap(leak => {
      const [copy, index] = path.normalize(leak.File).split(path.sep);
      if (copy === 'plain' && leak.RuleID === GUESS_RULE) return [];
      const shift = copy === 'plain' ? 1 : 0; // The empty line at the start.
      return [{ file: files[parseInt(index, 10)], start: leak.StartLine - shift, end: leak.EndLine - shift, rule: leak.RuleID }];
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** `files` are { path, content, added, isNewPath }. Without `added`, every line counts. */
function scanFiles(files, allowlist) {
  const blocklist = loadBlocklist();
  const isAdded = (file, start, end = start) => {
    if (!file.added) return true;
    for (let line = start; line <= end; line++) if (file.added.has(line)) return true;
    return false;
  };

  const findings = findSecrets(files)
    .filter(leak => isAdded(leak.file, leak.start, leak.end))
    .map(leak => ({ path: leak.file.path, line: leak.start, rule: leak.rule }));
  const binaries = [];
  for (const file of files) {
    if (file.isNewPath) findings.push(...findPrivate(file.path, blocklist).map(match => ({ ...match, path: file.path, line: null })));
    if (file.content.includes(0)) {
      binaries.push(file.path);
      continue;
    }
    file.content.toString('utf8').split('\n').forEach((line, i) => {
      if (isAdded(file, i + 1)) findings.push(...findPrivate(line, blocklist).map(match => ({ ...match, path: file.path, line: i + 1 })));
    });
  }

  // The path itself can hold a private term, and callers may log it.
  const display = file => {
    let text = file.normalize('NFKC');
    for (const { value } of findPrivate(file, blocklist)) text = text.split(value).join('***');
    return text.replace(/\p{Cc}/gu, '?');
  };
  const seen = new Set();
  return {
    findings: findings
      .filter(finding => !isAllowed(finding, allowlist))
      .map(({ path: file, line, rule }) => ({ file: display(file), line, rule }))
      .filter(finding => {
        const key = JSON.stringify(finding);
        return !seen.has(key) && seen.add(key);
      }),
    binaries: binaries.map(display)
  };
}

const scanStaged = ({ cwd = process.cwd() } = {}) => scanFiles(stagedFiles(cwd), loadAllowlist(cwd));

const scanText = (text, { cwd = process.cwd() } = {}) => scanFiles([{ path: 'text', content: Buffer.from(text) }], loadAllowlist(cwd));

function main([mode, target, ...rest]) {
  const isStaged = mode === 'staged' && target === undefined;
  if (!isStaged && !(mode === 'text' && target && rest.length === 0)) {
    console.error('usage: scan.js staged | scan.js text <file|->');
    return 2;
  }
  try {
    const { findings, binaries } = isStaged ? scanStaged() : scanText(fs.readFileSync(target === '-' ? 0 : target, 'utf8'));
    for (const file of binaries) console.error(`[commit-scan] note: ${file} is binary, so it was not checked for private information`);
    for (const { file, line, rule } of findings) console.error(`[commit-scan] ${file}${line === null ? ' (file name)' : `:${line}`}  ${rule}`);
    if (findings.length === 0) return 0;
    console.error(`[commit-scan] BLOCKED: ${findings.length} finding${findings.length === 1 ? '' : 's'}. Remove ${findings.length === 1 ? 'it' : 'them'}, or add a reviewed exception to ${ALLOWLIST}.`);
    return 1;
  } catch (error) {
    console.error(`[commit-scan] BLOCKED, could not scan: ${error.message}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { scanStaged, scanText };
