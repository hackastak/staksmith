#!/usr/bin/env node
/**
 * Run all tests
 *
 * Usage: node tests/run-all.js [--skip=<path>]...
 *
 * `--skip` leaves out the test files whose path inside tests/ starts with <path>.
 * One that matches nothing is an error, so a renamed folder can't go unnoticed.
 */

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const testsDir = __dirname;
const repoRoot = path.resolve(testsDir, '..');
const TEST_GLOB = 'tests/**/*.test.js';

function matchesTestGlob(relativePath) {
  const normalized = relativePath.split(path.sep).join('/');
  if (typeof path.matchesGlob === 'function') {
    return path.matchesGlob(normalized, TEST_GLOB);
  }

  return /^tests\/(?:.+\/)?[^/]+\.test\.js$/.test(normalized);
}

function walkFiles(dir, acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, acc);
    } else if (entry.isFile()) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function discoverTestFiles() {
  return walkFiles(testsDir)
    .map(fullPath => path.relative(repoRoot, fullPath))
    .filter(matchesTestGlob)
    .map(repoRelativePath => path.relative(testsDir, path.join(repoRoot, repoRelativePath)))
    .sort();
}

const args = process.argv.slice(2);
const skips = args.map(arg => /^--skip=(.+)$/.exec(arg)?.[1]);
if (skips.includes(undefined)) {
  console.error('usage: node tests/run-all.js [--skip=<path>]...');
  process.exit(2);
}

const isSkippedBy = (file, skip) => file.split(path.sep).join('/').startsWith(skip);
const allTestFiles = discoverTestFiles();
const unmatched = skips.filter(skip => !allTestFiles.some(file => isSkippedBy(file, skip)));
if (unmatched.length > 0) {
  console.error(`no test files match: ${unmatched.join(', ')}`);
  process.exit(2);
}
const testFiles = allTestFiles.filter(file => !skips.some(skip => isSkippedBy(file, skip)));

const BOX_W = 58; // inner width between ║ delimiters
const boxLine = s => `║${s.padEnd(BOX_W)}║`;

console.log('╔' + '═'.repeat(BOX_W) + '╗');
console.log(boxLine('           staksmith - Test Suite'));
console.log('╚' + '═'.repeat(BOX_W) + '╝');
console.log();
if (skips.length > 0) console.log(`Skipping ${allTestFiles.length - testFiles.length} of ${allTestFiles.length} test files: ${skips.join(', ')}\n`);

if (testFiles.length === 0) {
  console.log(allTestFiles.length > 0 ? '✗ All test files were skipped' : `✗ No test files matched ${TEST_GLOB}`);
  process.exit(1);
}

let totalPassed = 0;
let totalFailed = 0;
let totalTests = 0;

for (const testFile of testFiles) {
  const testPath = path.join(testsDir, testFile);
  const displayPath = testFile.split(path.sep).join('/');

  if (!fs.existsSync(testPath)) {
    console.log(`⚠ Skipping ${displayPath} (file not found)`);
    continue;
  }

  console.log(`\n━━━ Running ${displayPath} ━━━`);

  const result = spawnSync('node', [testPath], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const stdout = result.stdout || '';
  const stderr = result.stderr || '';

  // Show both stdout and stderr so hook warnings are visible
  if (stdout) console.log(stdout);
  if (stderr) console.log(stderr);

  // Parse results from combined output
  const combined = stdout + stderr;
  const passedMatch = combined.match(/Passed:\s*(\d+)/);
  const failedMatch = combined.match(/Failed:\s*(\d+)/);

  if (passedMatch) totalPassed += parseInt(passedMatch[1], 10);
  if (failedMatch) totalFailed += parseInt(failedMatch[1], 10);

  if (result.error) {
    console.log(`✗ ${displayPath} failed to start: ${result.error.message}`);
    totalFailed += failedMatch ? 0 : 1;
    continue;
  }

  if (result.status !== 0) {
    console.log(`✗ ${displayPath} exited with status ${result.status}`);
    totalFailed += failedMatch ? 0 : 1;
  }
}

totalTests = totalPassed + totalFailed;

console.log('\n╔' + '═'.repeat(BOX_W) + '╗');
console.log(boxLine('                     Final Results'));
console.log('╠' + '═'.repeat(BOX_W) + '╣');
console.log(boxLine(`  Total Tests: ${String(totalTests).padStart(4)}`));
console.log(boxLine(`  Passed:      ${String(totalPassed).padStart(4)}  ✓`));
console.log(boxLine(`  Failed:      ${String(totalFailed).padStart(4)}  ${totalFailed > 0 ? '✗' : ' '}`));
console.log('╚' + '═'.repeat(BOX_W) + '╝');

process.exit(totalFailed > 0 ? 1 : 0);
