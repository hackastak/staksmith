/**
 * Decision-Log library
 *
 * Produces a per-session "decision log" record, co-located in the repo the
 * work targeted (like an ADR, reviewable in-place). The record captures ONLY
 * the decisions the agent made and the questions it answered during a session.
 * It deliberately excludes the tool-call/action transcript and the list of
 * files changed: git plus the commit hash in the front-matter are the link to
 * the diff, and a decisions-only summary avoids dumping raw context into a
 * possibly-public repo.
 *
 * Content source: agent-authored markers. During a session the agent emits
 * HTML-comment markers in its own messages:
 *
 *   <!-- decision: chose X over Y because Z -->
 *   <!-- answered: should we break this down? -> yes, into 6 tasks -->
 *
 * This library greps those markers out of the session transcript and writes
 * them verbatim. There is no LLM call and no heuristic guessing: a session
 * with no markers produces no record.
 *
 * Cross-platform (Windows, macOS, Linux).
 */

const path = require('path');
const { runCommand, ensureDir, writeFile } = require('./utils');

const DECISION_RE = /<!--\s*decision:\s*([\s\S]*?)-->/gi;
const ANSWERED_RE = /<!--\s*answered:\s*([\s\S]*?)-->/gi;

/**
 * Pull every marker body matched by `re` out of a plain string.
 * Inner whitespace/newlines are collapsed to single spaces and trimmed;
 * empty markers are dropped.
 * @param {string} text
 * @param {RegExp} re - a global regex with one capture group
 * @returns {string[]}
 */
function matchMarkers(text, re) {
  if (!text || typeof text !== 'string') return [];
  const out = [];
  // Clone the regex so callers can reuse the shared constants safely
  // (global regexes carry lastIndex state).
  const rx = new RegExp(re.source, re.flags);
  let m;
  while ((m = rx.exec(text)) !== null) {
    const body = m[1].replace(/\s+/g, ' ').trim();
    if (body) out.push(body);
  }
  return out;
}

/**
 * Scan a plain string for decision + answered markers.
 * @param {string} text
 * @returns {{ decisions: string[], questions: string[] }}
 */
function scanMarkers(text) {
  return {
    decisions: matchMarkers(text, DECISION_RE),
    questions: matchMarkers(text, ANSWERED_RE)
  };
}

/**
 * Collect the agent's own text out of a Claude Code JSONL transcript.
 * Only assistant text blocks are considered, so a marker a user pastes in
 * does not land in the record.
 * @param {string} transcriptContent - raw JSONL
 * @returns {string} concatenated assistant text
 */
function collectAssistantText(transcriptContent) {
  if (!transcriptContent || typeof transcriptContent !== 'string') return '';
  const parts = [];
  for (const line of transcriptContent.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const isAssistant =
      entry.type === 'assistant' ||
      entry.role === 'assistant' ||
      entry.message?.role === 'assistant';
    if (!isAssistant) continue;

    const rawContent = entry.message?.content ?? entry.content;
    if (typeof rawContent === 'string') {
      parts.push(rawContent);
    } else if (Array.isArray(rawContent)) {
      for (const block of rawContent) {
        if (block && block.type === 'text' && typeof block.text === 'string') {
          parts.push(block.text);
        }
      }
    }
  }
  return parts.join('\n');
}

/**
 * Extract decision + answered markers from a transcript.
 * @param {string} transcriptContent - raw JSONL
 * @returns {{ decisions: string[], questions: string[] }}
 */
function extractFromTranscript(transcriptContent) {
  return scanMarkers(collectAssistantText(transcriptContent));
}

/**
 * Resolve the git root for the repo the session targeted.
 * @param {string} [cwd] - directory to resolve from (default: process.cwd())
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
 * Render the record markdown: YAML front-matter + Decisions + Questions only.
 * @param {object} rec
 * @param {string} rec.sessionId
 * @param {string} rec.start - start datetime
 * @param {string} rec.end - end datetime
 * @param {string|null} rec.commit - HEAD commit hash
 * @param {string[]} rec.decisions
 * @param {string[]} rec.questions
 * @returns {string}
 */
function buildDecisionRecord({ sessionId, start, end, commit, decisions = [], questions = [] }) {
  const fm = [
    '---',
    `session_id: ${sessionId}`,
    `start: ${start || 'unknown'}`,
    `end: ${end || 'unknown'}`,
    `commit: ${commit || 'unknown'}`,
    '---',
    ''
  ].join('\n');

  const decisionLines = decisions.length
    ? decisions.map(d => `- ${d}`).join('\n')
    : '- (none recorded)';

  const questionLines = questions.length
    ? questions.map(q => `- ${q}`).join('\n')
    : '- (none recorded)';

  return `${fm}## Decisions\n${decisionLines}\n\n## Questions answered\n${questionLines}\n`;
}

/**
 * Write a session's decision-log record into the target repo, if warranted.
 *
 * No-ops cleanly (returns a reason, writes nothing) when:
 *   - the session is not inside a git repo, or
 *   - the transcript carried no decision/answered markers.
 *
 * @param {object} opts
 * @param {string} [opts.cwd] - session working directory (default process.cwd())
 * @param {string} opts.sessionId
 * @param {string} opts.start - start datetime
 * @param {string} opts.end - end datetime
 * @param {string} opts.dateStr - YYYY-MM-DD for the filename
 * @param {string} opts.transcriptContent - raw JSONL transcript
 * @returns {{ written: boolean, path?: string, reason?: string, decisions?: number, questions?: number }}
 */
function writeDecisionRecord(opts = {}) {
  const {
    cwd = process.cwd(),
    sessionId,
    start,
    end,
    dateStr,
    transcriptContent
  } = opts;

  const repoRoot = resolveTargetRepo(cwd);
  if (!repoRoot) {
    return { written: false, reason: 'not-a-git-repo' };
  }

  const { decisions, questions } = extractFromTranscript(transcriptContent);
  if (decisions.length === 0 && questions.length === 0) {
    return { written: false, reason: 'no-markers' };
  }

  const commit = getHeadCommit(cwd);
  const dest = recordPath(repoRoot, dateStr, sessionId);
  const body = buildDecisionRecord({ sessionId, start, end, commit, decisions, questions });

  ensureDir(path.dirname(dest));
  writeFile(dest, body);

  return {
    written: true,
    path: dest,
    decisions: decisions.length,
    questions: questions.length
  };
}

module.exports = {
  DECISION_RE,
  ANSWERED_RE,
  matchMarkers,
  scanMarkers,
  collectAssistantText,
  extractFromTranscript,
  resolveTargetRepo,
  getHeadCommit,
  recordPath,
  buildDecisionRecord,
  writeDecisionRecord
};
