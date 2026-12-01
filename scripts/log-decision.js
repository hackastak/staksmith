#!/usr/bin/env node
/**
 * log-decision - append a decision (or answered question) to the current
 * repo's per-session decision log, as it is made.
 *
 * Harness-agnostic: this is a plain CLI the agent runs via its shell, so it
 * works identically under Claude Code, Cursor, OpenCode, and Codex. It writes
 * to <repo>/docs/audit/sessions/<date>--<session-id>.md and owns all the
 * find-or-create / front-matter plumbing (see scripts/lib/decision-log.js), so
 * the agent never hand-edits the file.
 *
 * Usage:
 *   node scripts/log-decision.js "chose X over Y because Z"
 *   node scripts/log-decision.js --question "should we split this? -> yes, 6 tasks"
 *   node scripts/log-decision.js --session my-session-id "text"
 *
 * Session id resolution (names the file so a session's entries group together):
 *   1. --session <id>
 *   2. $STAKSMITH_SESSION_ID or $CLAUDE_SESSION_ID
 *   3. current git branch
 *   4. "session"
 *
 * Exit codes: 0 on a successful write OR a clean no-op (outside a git repo);
 * 1 on a usage error (no text).
 */

const { getDateString } = require('./lib/utils');
const { appendDecision, resolveBranch } = require('./lib/decision-log');

function parseArgs(argv) {
  const opts = { kind: 'decision', session: null, parts: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--question' || a === '-q') {
      opts.kind = 'question';
    } else if (a === '--session' || a === '-s') {
      opts.session = argv[++i] || null;
    } else if (a === '--') {
      opts.parts.push(...argv.slice(i + 1));
      break;
    } else {
      opts.parts.push(a);
    }
  }
  opts.text = opts.parts.join(' ');
  return opts;
}

function resolveSessionId(cliSession) {
  return (
    cliSession ||
    process.env.STAKSMITH_SESSION_ID ||
    process.env.CLAUDE_SESSION_ID ||
    resolveBranch() ||
    'session'
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.text.trim()) {
    console.error('log-decision: nothing to log.');
    console.error('Usage: node scripts/log-decision.js [--question] [--session <id>] "text"');
    process.exit(1);
  }

  const sessionId = resolveSessionId(opts.session);
  const result = appendDecision({
    cwd: process.cwd(),
    sessionId,
    dateStr: getDateString(),
    kind: opts.kind,
    text: opts.text
  });

  if (result.written) {
    const label = result.kind === 'question' ? 'question' : 'decision';
    console.log(`Logged ${label} #${result.count} -> ${result.path}`);
    process.exit(0);
  }

  if (result.reason === 'not-a-git-repo') {
    console.error('log-decision: not inside a git repository; nothing logged.');
    process.exit(0); // clean no-op, not a failure
  }

  console.error(`log-decision: not logged (${result.reason}).`);
  process.exit(1);
}

main();
