/**
 * Contract for the "Surgical Changes" rule.
 * The canonical text lives in rules/common/coding-style.md.
 * The Cursor copy carries the same section.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../..');
const CANONICAL = 'rules/common/coding-style.md';
const CURSOR_COPY = '.cursor/rules/common-coding-style.md';
const MAX_SECTION_LINES = 10;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`    ${err.message}`);
    failed++;
  }
}

function read(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
}

/** The section from its heading up to the next level-two heading. */
function readSection(rel) {
  const sections = read(rel)
    .split(/^(?=## )/m)
    .filter(section => section.startsWith('## Surgical Changes\n'));
  assert.strictEqual(sections.length, 1, `${rel} needs exactly one Surgical Changes section`);
  return sections[0].trim();
}

console.log('\nsurgical-changes rule:');

test('stays within the line limit', () => {
  const lines = readSection(CANONICAL).split('\n').length;
  assert.ok(lines <= MAX_SECTION_LINES, `section is ${lines} lines`);
});

test('limits edits to the task and leaves nearby content alone', () => {
  const section = readSection(CANONICAL);
  assert.match(section, /touch only what the task needs/i);
  assert.match(section, /leave nearby code, comments, and formatting alone/i);
});

test('traces every changed line and reports unrelated problems', () => {
  const section = readSection(CANONICAL);
  assert.match(section, /every changed line must trace back to the request/i);
  assert.match(section, /report unrelated problems\W+do not fix them/i);
});

test('does not attribute the rule to Karpathy', () => {
  assert.doesNotMatch(read(CANONICAL), /karpathy/i);
  assert.doesNotMatch(read(CURSOR_COPY), /karpathy/i);
});

test('the Cursor copy has the same section', () => {
  assert.strictEqual(readSection(CURSOR_COPY), readSection(CANONICAL));
});

console.log(`\nResults: Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
