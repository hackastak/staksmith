/**
 * Run a command in its own process group, and kill the whole group when the
 * command ends, this process is told to stop, or the runner that started it
 * dies. Without this, a background process started by a check would outlive it,
 * and an agent would keep working and spending after its runner was killed.
 *
 * Usage: node supervise.js <command> [args...]
 */

const { spawn } = require('child_process');

const PARENT_CHECK_MS = 500;
const GRACE_MS = 3000;

const parent = process.ppid;
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit', detached: true });
let stopping = false;

function signalGroup(signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Nothing was left to kill, or the command never started.
  }
}

function finish(code) {
  signalGroup('SIGKILL');
  process.exit(code);
}

/** Ask first, so an agent can stop commands it runs in groups of their own. */
function stop() {
  if (stopping) return;
  stopping = true;
  signalGroup('SIGTERM');
  setTimeout(() => finish(1), GRACE_MS);
}

// The group doesn't get the terminal's Ctrl-C, so pass on every way of stopping.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
// An orphan is handed to process 1, which may have happened before `parent` was read.
setInterval(() => {
  if (process.ppid !== parent || process.ppid === 1) stop();
}, PARENT_CHECK_MS);
child.on('error', error => {
  console.error(error.message);
  finish(127);
});
child.on('exit', code => finish(stopping ? 1 : code ?? 1));
