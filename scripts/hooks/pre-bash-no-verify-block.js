#!/usr/bin/env node
/**
 * Blocks commands that skip the pre-commit hook: `git commit` with --no-verify,
 * -n or a core.hooksPath override, and changes to core.hooksPath itself. It stops an agent from taking the shortcut, but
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

/**
 * Split a script into commands, each a list of unquoted words. Commands inside
 * $(...) and backticks are listed too, and leave nothing in the word around them.
 * Skips comments, redirects and heredoc bodies.
 */
function parseCommands(script) {
  const commands = [];
  let i = 0;

  /** Skip $((...)), leaving `i` on its last character. False if this is not arithmetic. */
  function skipArithmetic() {
    let depth = 0;
    for (let j = i + 1; j < script.length; j++) {
      if (script[j] === '(') depth++;
      else if (script[j] === ')' && --depth === 0) {
        if (script[j - 1] !== ')') return false;
        i = j;
        return true;
      }
    }
    return false;
  }

  /** Read a substitution that starts at `i`, if there is one, leaving `i` on its last character. */
  function readSubstitution() {
    if (script[i] === '`') {
      i++;
      readList('`');
      return true;
    }
    if (!script.startsWith('$(', i)) return false;
    if (script.startsWith('$((', i) && skipArithmetic()) return true;
    i += 2;
    readList(')');
    return true;
  }

  /** Read commands up to `closer`, or to the end of the script. */
  function readList(closer) {
    const heredocs = [];
    let words = [];
    let word = null;
    let depth = 0;
    let isTarget = false; // The next word is where a redirect points, not an argument.
    commands.push(words);
    const endWord = () => {
      if (word === null) return;
      if (!isTarget) words.push(word);
      isTarget = false;
      word = null;
    };
    const endCommand = () => {
      endWord();
      isTarget = false;
      words = [];
      commands.push(words);
    };

    for (; i < script.length; i++) {
      const ch = script[i];
      if (ch === closer && depth === 0) break;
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
          if (readSubstitution()) continue;
          if (script[i] === '\\' && /["\\$`\n]/.test(script[i + 1] ?? '')) i++;
          word += script[i];
        }
      } else if (ch === '`' || ch === '$') {
        word = word ?? '';
        if (!readSubstitution()) word += ch;
      } else if (ch === '#' && word === null) {
        const end = script.indexOf('\n', i);
        i = end === -1 ? script.length : end - 1;
      } else if (script.startsWith('<<<', i)) {
        endWord();
        isTarget = true;
        i += 2;
      } else if (script.startsWith('<<', i)) {
        const heredoc = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([^\s;&|<>()]+))/.exec(script.slice(i));
        endWord();
        if (heredoc) {
          heredocs.push({ tabs: heredoc[1] === '-', end: heredoc[2] ?? heredoc[3] ?? heredoc[4] });
          i += heredoc[0].length - 1;
        } else i++;
      } else if (/[<>]/.test(ch) || script.startsWith('&>', i)) {
        // Digits right before it are a file descriptor, as in 2>file.
        if (/^\d+$/.test(word ?? '') && /\d/.test(script[i - 1])) word = null;
        endWord();
        i += /^(?:&>>?|>>|>\||>&|<&|<>|[<>])/.exec(script.slice(i, i + 3))[0].length - 1;
        // <(...) and >(...) hold commands, which are read like any other.
        isTarget = script[i + 1] !== '(';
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
      } else if (/[;&|()]/.test(ch)) {
        if (ch === '(') depth++;
        else if (ch === ')' && depth > 0) depth--;
        endCommand();
      } else if (/\s/.test(ch)) endWord();
      else word = (word ?? '') + ch;
    }
    endWord();
  }

  readList(null);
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

const HOOKS_PATH = /^core\.hookspath\b/i;

/** True if these `git config` arguments change core.hooksPath, rather than read it. */
function changesHooksPath(args) {
  const key = args.findIndex(arg => HOOKS_PATH.test(arg));
  if (key === -1) return false;
  const before = args.slice(0, key);
  if (before.some(arg => /^(?:--get.*|get)$/.test(arg))) return false;
  return args.length > key + 1 || before.some(arg => /^(?:--unset.*|--add|--replace-all|set|unset)$/.test(arg));
}

/** True if the command sets core.hooksPath through git's environment variables. */
function setsHooksPathInEnv(words) {
  const isPrefix = word => /^(?:\w+=|-)/.test(word) || ['env', 'export'].includes(path.basename(word));
  const end = words.findIndex(word => !isPrefix(word));
  return words.slice(0, end === -1 ? undefined : end).some(word =>
    /^GIT_CONFIG_KEY_\d+=core\.hookspath$/i.test(word) || /^GIT_CONFIG_PARAMETERS=.*core\.hookspath/is.test(word));
}

function bypassesHook(script) {
  return parseCommands(script).some(words => setsHooksPathInEnv(words) || words.some((word, start) => {
    const name = path.basename(word);
    if (SHELLS.has(name)) {
      const flag = words.findIndex((arg, i) => i > start && /^-[a-z]*c$/.test(arg));
      return flag !== -1 && words[flag + 1] !== undefined && bypassesHook(words[flag + 1]);
    }
    if (name !== 'git') return false;
    let i = start + 1;
    let overridesPath = false;
    for (; i < words.length && words[i].startsWith('-'); i++) {
      const inline = /^--config-env=(.*)$/s.exec(words[i]);
      const value = inline ? inline[1] : GIT_VALUE_OPTIONS.has(words[i]) ? words[++i] : '';
      if (HOOKS_PATH.test(value ?? '')) overridesPath = true;
    }
    const args = words.slice(i + 1);
    if (words[i] === 'config') return changesHooksPath(args);
    return words[i] === 'commit' && (overridesPath || skipsHook(args));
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
    console.error('[Hook] BLOCKED: this command skips or turns off the pre-commit hook, which may scan for secrets.');
    console.error('[Hook] Commit without --no-verify or -n, and leave core.hooksPath as it is. If the hook fails, fix what it reports or ask the user.');
    process.exitCode = 2;
    return;
  }
  process.stdout.write(raw);
});
