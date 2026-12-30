/**
 * Tests for the arguments of tests/run-all.js. They only cover the errors and
 * a run that skips almost everything, so the suite doesn't run itself.
 *
 * Run with: node tests/scripts/run-all.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testsDir = path.join(__dirname, '..');
const runAll = (...args) => spawnSync(process.execPath, [path.join(testsDir, 'run-all.js'), ...args], { encoding: 'utf8' });

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}\n    Error: ${err.message}`);
    failed++;
  }
}

const hasTestFile = dir => fs.readdirSync(dir, { withFileTypes: true }).some(entry =>
  entry.isDirectory() ? hasTestFile(path.join(dir, entry.name)) : entry.name.endsWith('.test.js')
);

const testSubdirSkips = () => fs.readdirSync(testsDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && hasTestFile(path.join(testsDir, entry.name)))
  .map(entry => `--skip=${entry.name}/`);

console.log('\n=== Testing run-all.js ===\n');

test('--skip leaves out the matching files and runs the rest', () => {
  const result = runAll(...testSubdirSkips(), '--skip=opencode');
  assert.strictEqual(result.status, 0, result.stderr);
  assert.match(result.stdout, /Running codex-config\.test\.js/);
  assert.doesNotMatch(result.stdout, /Running (opencode-config|scripts\/)/);
});

test('skipping every test file reports that all test files were skipped', () => {
  const topLevel = fs.readdirSync(testsDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.js'))
    .map(entry => `--skip=${entry.name}`);
  const result = runAll(...testSubdirSkips(), ...topLevel);
  assert.strictEqual(result.status, 1);
  assert.match(result.stdout, /All test files were skipped/);
});

test('a --skip that matches nothing is an error', () => {
  const result = runAll('--skip=no-such-folder/');
  assert.strictEqual(result.status, 2);
  assert.match(result.stderr, /no test files match: no-such-folder\//);
});

test('an unknown argument is an error', () => {
  for (const arg of ['--skip', '--skip=', 'factory/']) assert.strictEqual(runAll(arg).status, 2, arg);
});

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
