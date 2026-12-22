/**
 * Run commands that execute code an agent wrote.
 *
 * They get a throwaway home folder and a short list of environment variables,
 * inside a macOS sandbox that hides the real home folder and the keychain.
 * They can use the internet, since tools and dependencies are downloaded, but
 * have no credentials to use there. They can't reach services on this machine.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const SUPERVISOR = path.join(__dirname, 'supervise.js');
const PASSED_THROUGH = ['LANG', 'LC_ALL', 'LC_CTYPE', 'LOGNAME', 'SHELL', 'TERM', 'TZ', 'USER'];

// System services a build needs: DNS, certificates, user lookup, logging, file
// events. Everything else is off, including the keychain, the clipboard, and
// anything that can start a process outside the sandbox.
const SERVICES = [
  'com.apple.SystemConfiguration.DNSConfiguration', 'com.apple.SystemConfiguration.configd', 'com.apple.trustd', 'com.apple.trustd.agent',
  'com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.bsd.dirhelper',
  'com.apple.logd', 'com.apple.system.logger', 'com.apple.system.notification_center', 'com.apple.diagnosticd', 'com.apple.FSEvents'
];

/** Folders outside the home that hold other programs' files. Homebrew keeps database files in its `var`. */
const SHARED_DIRS = [
  '/private/tmp', '/private/var/tmp', '/private/var/folders', '/Volumes', '/Users/Shared', '/opt/homebrew/var', '/usr/local/var'
];

const isWithin = (parent, child) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);

/**
 * The installation this Node runs from, which is often inside the home folder.
 * Commands may read all of it, so it must not contain a folder that is hidden from them.
 */
function nodeRoot(execPath = process.execPath) {
  const root = path.dirname(path.dirname(fs.realpathSync(execPath)));
  const exposed = [fs.realpathSync(os.homedir()), ...SHARED_DIRS].find(dir => fs.existsSync(dir) && isWithin(root, dir));
  if (exposed) throw new Error(`Node is installed in ${root}, so the sandbox cannot hide ${exposed}. Run the factory with a Node from its own folder, such as one from nvm`);
  return root;
}

/** An allowlist, so a credential nobody thought of stays out by default. */
function safeEnv(env, extra = {}) {
  const home = os.homedir();
  const nodeBin = path.dirname(process.execPath);
  const dirs = (env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir) && !isWithin(home, dir));
  const kept = PASSED_THROUGH.filter(name => env[name] !== undefined).map(name => [name, env[name]]);
  return { ...Object.fromEntries(kept), PATH: [...new Set([nodeBin, ...dirs])].join(path.delimiter), GIT_TERMINAL_PROMPT: '0', ...extra };
}

/**
 * TCP ports something on this machine is already listening on. Blocking them by
 * number also covers this machine's own network address, which a localhost rule
 * doesn't match. Web and DNS ports stay open, or nothing could be downloaded.
 */
function portsInUse() {
  const result = spawnSync('/usr/sbin/netstat', ['-anp', 'tcp'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('cannot list the ports in use, so cannot block them');
  const ports = result.stdout.split('\n').filter(line => /\bLISTEN\b/.test(line)).map(line => Number(line.trim().split(/\s+/)[3].split('.').pop()));
  return [...new Set(ports)].filter(port => port > 0 && ![53, 80, 443].includes(port));
}

/**
 * macOS mktemp ignores TMPDIR unless it is given a template, and the shared
 * folder it uses instead is off limits.
 */
const MKTEMP = `#!/bin/sh
for arg; do case "$arg" in -d|-q|-u|-dq|-qd) ;; *) exec /usr/bin/mktemp "$@" ;; esac; done
exec /usr/bin/mktemp "$@" "$TMPDIR/tmp.XXXXXXXXXX"
`;

/** False when `dir` is gone, or was swapped for a link to somewhere else. */
function isInPlace(dir) {
  try {
    return fs.realpathSync(dir) === dir;
  } catch {
    return false;
  }
}

/**
 * Agent-written code can write to its folders, so it may have swapped one for a
 * link to a folder it can't reach. Call this before using one from outside the
 * sandbox. Never resolve the link instead: that is what the swap is after.
 */
function assertInPlace(dir) {
  if (!isInPlace(dir)) throw new Error(`${dir} is missing or was replaced with a link`);
}

/** The runner's own files for a home. Beside it, not in it, so the code using that home can't change them. */
const toolsDir = home => `${home}-tools`;

/** Prepare a throwaway home. Returns the environment that points tools at it. */
function homeEnv(home) {
  fs.mkdirSync(home, { recursive: true });
  assertInPlace(home);
  const [bin, tmp] = [toolsDir(home), path.join(home, 'tmp')];
  for (const dir of [bin, tmp]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, 'mktemp'), MKTEMP, { mode: 0o755 });
  // zsh ignores TMPDIR for here-documents and uses this instead.
  return { HOME: home, TMPDIR: tmp, TMPPREFIX: path.join(tmp, 'zsh'), bin };
}

function profile({ writable, readable, localhost }) {
  const subpaths = list => list.map(p => `(subpath ${JSON.stringify(p)})`).join(' ');
  const names = SERVICES.map(name => `(global-name ${JSON.stringify(name)})`).join(' ');
  const hidden = subpaths([fs.realpathSync(os.homedir()), ...SHARED_DIRS]);
  // The last matching rule wins.
  return `(version 1)
(allow default)
(deny file-write*)
(deny file-read* ${hidden})
(allow file-read-metadata ${hidden})
(allow file-read* ${subpaths([...readable, ...writable])})
(allow file-write* ${subpaths(writable)} (regex #"^/dev/(null|zero|tty|stdout|stderr|dtracehelper|fd/[0-9]+)$"))
(deny file-write-unlink ${writable.map(p => `(literal ${JSON.stringify(p)})`).join(' ')})
(deny mach-lookup)
(allow mach-lookup ${names})
(deny mach-register)
(deny job-creation)
(deny appleevent-send)
(deny signal)
(allow signal (target same-sandbox))
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny sysctl-read (sysctl-name-prefix "kern.proc"))
(deny network-outbound (remote unix-socket))
(allow network-outbound (literal "/private/var/run/mDNSResponder"))
(deny network-outbound (remote ip "localhost:${localhost ? '80' : '*'}") (remote ip "localhost:443"))
${portsInUse().map(port => `(deny network-outbound (remote ip "*:${port}"))`).join('\n')}`;
}

function assertAvailable() {
  if (process.platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC)) {
    throw new Error('the factory runs agent-written code in a macOS sandbox, and sandbox-exec is not available here');
  }
  nodeRoot();
}

/**
 * `home` is a throwaway home. Only it and `cwd` are writable, and both must be
 * given as real paths. `localhost` lets a command talk to its own child processes
 * over TCP. Anything the command leaves running in its process group is killed. A
 * process that moved to another group survives, but can still only write to this
 * `cwd` and `home`, so never reuse them for another check.
 */
function runSandboxed([command, ...args], { cwd, home, readable = [], localhost = false, env = process.env, timeoutMs }) {
  assertAvailable();
  assertInPlace(cwd);
  const { bin, ...vars } = homeEnv(home);
  const rules = profile({ localhost, writable: [cwd, home], readable: [nodeRoot(), bin, ...readable].map(p => fs.realpathSync(p)) });
  const base = safeEnv(env, { CI: 'true', ...vars });
  return spawnSync(process.execPath, [SUPERVISOR, SANDBOX_EXEC, '-p', rules, command, ...args], {
    cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
    env: { ...base, PATH: `${bin}${path.delimiter}${base.PATH}` }
  });
}

module.exports = { SHARED_DIRS, SUPERVISOR, assertAvailable, assertInPlace, homeEnv, isInPlace, nodeRoot, runSandboxed, safeEnv, toolsDir };
