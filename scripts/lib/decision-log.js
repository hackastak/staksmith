/**
 * Decision-Log library
 *
 * Maintains a per-session "decision log" co-located in the repo the work
 * targeted (like an ADR, reviewable in-place). The log captures ONLY the
 * decisions the agent made and the questions it answered: it deliberately
 * excludes the tool-call transcript and the list of files changed, so it is
 * safe to keep in a possibly-public repo.
 *
 * Capture is append-as-you-go and harness-agnostic: during a session the agent
 * runs `scripts/log-decision.js` each time it settles a non-obvious choice, and
 * that record grows live. There is no session-end hook and no transcript
 * parsing, so the same mechanism works under Claude Code, Cursor, OpenCode, and
 * Codex. This library owns the deterministic plumbing (git-root resolution,
 * file path, parse/render) so the agent never hand-edits the file.
 *
 * File format (machine-managed; items are list bullets under fixed headings):
 *
 *   ---
 *   session_id: <id>
 *   start: <YYYY-MM-DD HH:MM:SS>
 *   start_commit: <hash|unknown>
 *   last_updated: <YYYY-MM-DD HH:MM:SS>
 *   ---
 *
 *   ## Decisions
 *
 *   - chose X over Y because Z
 *
 *   ## Questions answered
 *
 *   - should we split this? -> yes, 6 tasks
 *
 * Cross-platform (Windows, macOS, Linux).
 */

const path = require('path');
const fs = require('fs');
const { runCommand, ensureDir, writeFile, readFile, getDateTimeString } = require('./utils');

const DECISIONS_HEADING = '## Decisions';
const QUESTIONS_HEADING = '## Questions answered';

/**
 * Collapse whitespace/newlines in a marker body to a single line and trim.
 * @param {string} text
 * @returns {string}
 */
function normalizeText(text) {
  if (!text || typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Resolve the git root for the repo the session targeted.
 * @param {string} [cwd]
 * @returns {string|null} absolute repo root, or null when not in a git repo
 */
function resolveTargetRepo(cwd = process.cwd()) {
  const result = runCommand('git rev-parse --show-toplevel', { cwd });
  if (!result.success) return null;
  const root = (result.output || '').trim();
  return root || null;
}

/**
 * Current HEAD commit hash for a repo, or null if unavailable.
 * @param {string} [cwd]
 * @returns {string|null}
 */
function getHeadCommit(cwd = process.cwd()) {
  const result = runCommand('git rev-parse HEAD', { cwd });
  if (!result.success) return null;
  const hash = (result.output || '').trim();
  return hash || null;
}

/**
 * Current branch name for a repo, or null if unavailable/detached.
 * @param {string} [cwd]
 * @returns {string|null}
 */
function resolveBranch(cwd = process.cwd()) {
  const result = runCommand('git rev-parse --abbrev-ref HEAD', { cwd });
  if (!result.success) return null;
  const branch = (result.output || '').trim();
  if (!branch || branch === 'HEAD') return null; // detached
  return branch;
}

/**
 * Destination path for a session's record inside the target repo.
 * @param {string} repoRoot
 * @param {string} dateStr - YYYY-MM-DD
 * @param {string} sessionId
 * @returns {string}
 */
function recordPath(repoRoot, dateStr, sessionId) {
  const safeId = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '-');
  return path.join(repoRoot, 'docs', 'audit', 'sessions', `${dateStr}--${safeId}.md`);
}

/**
 * Parse an existing record file into its metadata and item lists.
 * Tolerant: unknown front-matter keys are kept, non-bullet prose is ignored.
 * @param {string} content
 * @returns {{ meta: object, decisions: string[], questions: string[] }}
 */
function parseRecord(content) {
  const meta = {};
  const decisions = [];
  const questions = [];
  if (!content || typeof content !== 'string') {
    return { meta, decisions, questions };
  }

  const fm = content.match(/^---\n([\s\S]*?)\n---/);
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
      if (kv) meta[kv[1]] = kv[2].trim();
    }
  }

  let mode = null;
  for (const line of content.split('\n')) {
    if (line.startsWith('## ')) {
      if (line.trim() === DECISIONS_HEADING) mode = 'decisions';
      else if (line.trim() === QUESTIONS_HEADING) mode = 'questions';
      else mode = null;
      continue;
    }
    const bullet = line.match(/^-\s+(.*)$/);
    if (bullet && mode === 'decisions') decisions.push(bullet[1].trim());
    else if (bullet && mode === 'questions') questions.push(bullet[1].trim());
  }

  return { meta, decisions, questions };
}

/**
 * Render a record from metadata + item lists. Empty sections render as a bare
 * heading so that later appends stay clean (no placeholder bullets to re-parse).
 * @param {object} rec
 * @param {object} rec.meta - { session_id, start, start_commit, last_updated }
 * @param {string[]} rec.decisions
 * @param {string[]} rec.questions
 * @returns {string}
 */
function renderRecord({ meta = {}, decisions = [], questions = [] }) {
  const fm = [
    '---',
    `session_id: ${meta.session_id || 'unknown'}`,
    `start: ${meta.start || 'unknown'}`,
    `start_commit: ${meta.start_commit || 'unknown'}`,
    `last_updated: ${meta.last_updated || meta.start || 'unknown'}`,
    '---',
    ''
  ].join('\n');

  const section = (heading, items) =>
    items.length ? `${heading}\n\n${items.map(i => `- ${i}`).join('\n')}\n` : `${heading}\n`;

  return `${fm}\n${section(DECISIONS_HEADING, decisions)}\n${section(QUESTIONS_HEADING, questions)}`;
}

/**
 * Append one decision or answered-question to a session's record, creating the
 * file (with front-matter) on the first call of the session.
 *
 * No-ops cleanly (writes nothing, returns a reason) when the session is not
 * inside a git repo, or when the text is empty.
 *
 * @param {object} opts
 * @param {string} [opts.cwd] - session working directory (default process.cwd())
 * @param {string} opts.sessionId - stable per-session id (names the file)
 * @param {string} opts.dateStr - YYYY-MM-DD for the filename + front-matter
 * @param {('decision'|'question')} [opts.kind] - which section (default 'decision')
 * @param {string} opts.text - the single-line entry
 * @param {string} [opts.now] - timestamp override (testing)
 * @param {string|null} [opts.commit] - start-commit override (testing)
 * @returns {{ written: boolean, path?: string, reason?: string, kind?: string, count?: number }}
 */
function appendDecision(opts = {}) {
  const {
    cwd = process.cwd(),
    sessionId,
    dateStr,
    kind = 'decision',
    text,
    now,
    commit
  } = opts;

  const entry = normalizeText(text);
  if (!entry) {
    return { written: false, reason: 'empty-text' };
  }

  const repoRoot = resolveTargetRepo(cwd);
  if (!repoRoot) {
    return { written: false, reason: 'not-a-git-repo' };
  }

  const dest = recordPath(repoRoot, dateStr, sessionId);
  const stamp = now || getDateTimeString();

  let record;
  if (fs.existsSync(dest)) {
    record = parseRecord(readFile(dest) || '');
    // Preserve the original start + start_commit; refresh last_updated below.
    if (!record.meta.session_id) record.meta.session_id = sessionId;
    if (!record.meta.start) record.meta.start = stamp;
    if (!record.meta.start_commit) {
      record.meta.start_commit = (commit !== undefined ? commit : getHeadCommit(cwd)) || 'unknown';
    }
  } else {
    record = {
      meta: {
        session_id: sessionId,
        start: stamp,
        start_commit: (commit !== undefined ? commit : getHeadCommit(cwd)) || 'unknown'
      },
      decisions: [],
      questions: []
    };
  }

  record.meta.last_updated = stamp;
  if (kind === 'question') record.questions.push(entry);
  else record.decisions.push(entry);

  ensureDir(path.dirname(dest));
  writeFile(dest, renderRecord(record));

  return {
    written: true,
    path: dest,
    kind: kind === 'question' ? 'question' : 'decision',
    count: kind === 'question' ? record.questions.length : record.decisions.length
  };
}

module.exports = {
  DECISIONS_HEADING,
  QUESTIONS_HEADING,
  normalizeText,
  resolveTargetRepo,
  getHeadCommit,
  resolveBranch,
  recordPath,
  parseRecord,
  renderRecord,
  appendDecision
};
