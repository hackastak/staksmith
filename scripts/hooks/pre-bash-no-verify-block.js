#!/usr/bin/env node
/**
 * Blocks `git commit` commands that skip the pre-commit hook: --no-verify, -n,
 * or a core.hooksPath override. It stops an agent from taking the shortcut, but
 * it is not a sandbox: a script that runs git itself is not seen.
 */

'use strict';

const path = require('path');

const MAX_STDIN = 1024 * 1024;
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);
const COMMIT_VALUE_OPTIONS = new Set([
  '--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message',
  '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file'
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

/** Split a script into commands, each a list of unquoted words. Skips comments and heredoc bodies. */
function parseCommands(script) {
  const commands = [[]];
  const heredocs = [];
  let word = null;
  const endWord = () => {
    if (word !== null) commands[commands.length - 1].push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    commands.push([]);
  };

  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (ch === '\\') {
      i++;
      if (script[i] !== '\n') word = (word ?? '') + (script[i] ?? '');
    } else if (ch === "'") {
      const end = script.indexOf("'", i + 1);
      word = (word ?? '') + script.slice(i + 1, end === -1 ? undefined : end);
      i = end === -1 ? script.length : end;
    } else if (ch === '"') {
      word = word ?? '';
      for (i++; i < script.length && script[i] !== '"'; i++) {
        if (script[i] === '\\' && /["\\$`\n]/.test(script[i + 1] ?? '')) i++;
        word += script[i];
      }
    } else if (ch === '#' && word === null) {
      const end = script.indexOf('\n', i);
      i = end === -1 ? script.length : end - 1;
    } else if (script.startsWith('<<<', i)) {
      endWord();
      i += 2;
    } else if (script.startsWith('<<', i)) {
      const heredoc = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([^\s;&|<>()]+))/.exec(script.slice(i));
      endWord();
      if (heredoc) {
        heredocs.push({ tabs: heredoc[1] === '-', end: heredoc[2] ?? heredoc[3] ?? heredoc[4] });
        i += heredoc[0].length - 1;
      } else i++;
    } else if (ch === '\n') {
      endCommand();
      for (const { tabs, end } of heredocs.splice(0)) {
        for (let done = false; !done && i < script.length; ) {
          const next = script.indexOf('\n', i + 1);
          const line = script.slice(i + 1, next === -1 ? undefined : next);
          done = (tabs ? line.replace(/^\t+/, '') : line) === end;
          i = next === -1 ? script.length : next;
        }
      }
    } else if (/[;&|()`]/.test(ch)) endCommand();
    else if (/\s/.test(ch)) endWord();
    else word = (word ?? '') + ch;
  }
  endWord();
  return commands;
}

/** True if these `git commit` arguments turn the hook off. */
function skipsHook(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return false;
    // Git accepts any unambiguous start of a long option.
    if (arg.length >= '--no-v'.length && '--no-verify'.startsWith(arg)) return true;
    if (COMMIT_VALUE_OPTIONS.has(arg)) i++;
    else if (/^-[^-]/.test(arg)) {
      for (let j = 1; j < arg.length; j++) {
        if (arg[j] === 'n') return true;
        if ('mFCct'.includes(arg[j])) {
          if (j === arg.length - 1) i++;
          break;
        }
        if ('Su'.includes(arg[j])) break;
      }
    }
  }
  return false;
}

function bypassesHook(script) {
  return parseCommands(script).some(words => words.some((word, start) => {
    const name = path.basename(word);
    if (SHELLS.has(name)) {
      const flag = words.findIndex((arg, i) => i > start && /^-[a-z]*c$/.test(arg));
      return flag !== -1 && words[flag + 1] !== undefined && bypassesHook(words[flag + 1]);
    }
    if (name !== 'git') return false;
    let i = start + 1;
    let overridesPath = false;
    for (; i < words.length && words[i].startsWith('-'); i++) {
      if (!GIT_VALUE_OPTIONS.has(words[i])) continue;
      i++;
      if (/^core\.hookspath\b/i.test(words[i] ?? '')) overridesPath = true;
    }
    return words[i] === 'commit' && (overridesPath || skipsHook(words.slice(i + 1)));
  }));
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  if (raw.length < MAX_STDIN) raw += chunk.substring(0, MAX_STDIN - raw.length);
});
process.stdin.on('end', () => {
  let command = '';
  try {
    command = String(JSON.parse(raw).tool_input?.command || '');
  } catch {
    // Not a tool call this hook understands, so pass it through.
  }
  if (bypassesHook(command)) {
    console.error('[Hook] BLOCKED: this git commit skips the pre-commit hook, which scans for secrets.');
    console.error('[Hook] Commit without --no-verify, -n or a core.hooksPath override. If the hook fails, fix what it reports or ask the user.');
    process.exitCode = 2;
    return;
  }
  process.stdout.write(raw);
});
