'use strict';

/**
 * Finds private information in one line of text: email addresses, home folder
 * paths, internal hosts, and terms from the user's own blocklist.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Addresses that can't belong to anyone, and git@host, which is an SSH remote.
const SAFE_EMAIL = /^git@|@(?:[^@]+\.)?example\.(?:com|net|org)$|\.(?:example|invalid|test|localhost)$|@[1-9]x\.(?:png|jpe?g|webp|gif|avif)$/i;
const PLACEHOLDER_USER = /^(?:you|user|username|your[-_]?(?:user)?name|name|me|runner|shared|public|example)$/i;
// Names every Docker, Kubernetes or Google Cloud setup shares.
const SAFE_HOST = /(?:^|\.)(?:docker\.internal|google\.internal|cluster\.local)$/i;

const RULES = [
  {
    // The lookbehind keeps a long run of letters from taking quadratic time.
    rule: 'email',
    pattern: /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi,
    keep: match => !SAFE_EMAIL.test(match[0])
  },
  {
    // It may also directly follow a compiler flag (-I) or an escape such as \n.
    rule: 'home-path',
    pattern: /(?:(?<![\w.-])|(?<=(?<![\w-])-[A-Za-z])|(?<=\\[abfnrtv0]))(?:\/(?:Users|home)\/|\\{1,2}Users\\{1,2})([\p{L}\p{N}_][\p{L}\p{N}._-]*)/gu,
    keep: match => !PLACEHOLDER_USER.test(match[1])
  },
  {
    rule: 'internal-host',
    pattern: /(?<![\w.-])(?:[a-z0-9-]+\.)+(?:corp|lan|intranet|localdomain|home\.arpa|ts\.net)(?![\w-]|\.\w)/gi,
    keep: () => true
  },
  {
    // `.local` and `.internal` are also file and property names (.env.local,
    // this.internal), so they only count in a URL, after an @ or before a port.
    rule: 'internal-host',
    pattern: /(?:(?<=:\/\/|@)(?:[a-z0-9-]+\.)+(?:local|internal)(?![\w-]|\.\w)|(?<![\w.-])(?:[a-z0-9-]+\.)+(?:local|internal)(?=:\d))/gi,
    keep: match => !SAFE_HOST.test(match[0])
  },
  {
    // An address ending in 0 names a whole network, not a machine.
    rule: 'internal-host',
    pattern: /(?<![\w.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\w]|\.\d)/g,
    keep: match => match[0].split('.').every(part => Number(part) <= 255) && !match[0].endsWith('.0')
  }
];

const blocklistPath = () => path.join(os.homedir(), '.config', 'staksmith', 'commit-blocklist.txt');

/**
 * A term matches whole words in any case, and its words may be joined by
 * spaces, dashes, underscores or nothing. A leading or trailing `*` lets it
 * match inside a longer word.
 */
function termPattern(term) {
  const words = term.replace(/^\*|\*$/g, '').split(/[\s_-]+/).filter(Boolean);
  if (words.length === 0) return null;
  const body = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]*');
  const before = term.startsWith('*') ? '' : '(?<![\\p{L}\\p{N}])';
  const after = term.endsWith('*') ? '' : '(?![\\p{L}\\p{N}])';
  return new RegExp(`${before}${body}${after}`, 'giu');
}

/** Reads the blocklist. Throws when it is missing or has no terms, and never quotes it. */
function loadBlocklist(file = blocklistPath()) {
  const help = `Create it with one private term per line, such as an employer, client or project name. Lines starting with # are comments.`;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`the blocklist ${file} does not exist. ${help}`);
    throw new Error(`cannot read the blocklist ${file} (${error.code})`);
  }
  const patterns = text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .map(line => line.normalize('NFKC').trim())
    .filter(line => line && !line.startsWith('#'))
    .map(termPattern)
    .filter(Boolean);
  if (patterns.length === 0) throw new Error(`the blocklist ${file} is empty. ${help}`);
  return patterns;
}

/** Every private match in a line, as { rule, value, index }. Callers must not print `value`. */
function findPrivate(line, blocklist) {
  const text = line.normalize('NFKC');
  const found = RULES.flatMap(({ rule, pattern, keep }) =>
    [...text.matchAll(pattern)].filter(keep).map(match => ({ rule, value: match[0], index: match.index })));
  const terms = blocklist.flatMap(pattern =>
    [...text.matchAll(pattern)].map(match => ({ rule: 'blocklist', value: match[0], index: match.index })));
  return [...found, ...terms];
}

module.exports = { blocklistPath, findPrivate, loadBlocklist };
