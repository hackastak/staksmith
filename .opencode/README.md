# OpenCode staksmith Plugin

> ⚠️ This README is specific to OpenCode usage.  
> For Claude Code, Cursor and Codex, see the [root README](../README.md).

staksmith plugin for OpenCode - agents, commands, hooks, and skills.

## Installation

There are two ways to use staksmith:

1. **Direct clone (works today)**  
   Clone the repository and run OpenCode directly inside it. See Option 2.

2. **npm package (not published yet)**  
   Option 1 describes how it will work once the `staksmith` package is on npm.

Choose the method that matches your workflow below.

### Option 1: npm Package (not published yet)

```bash
npm install staksmith
```

Add to your `opencode.json`:

```json
{
  "plugin": ["staksmith"]
}
```

This loads the staksmith OpenCode plugin module from npm:
- hook/event integrations
- bundled custom tools exported by the plugin

It does **not** auto-register the full staksmith command/agent/instruction catalog in your project config. For the full OpenCode setup, either:
- run OpenCode inside this repository, or
- copy the relevant `.opencode/commands/`, `.opencode/prompts/`, `.opencode/instructions/`, and the `instructions`, `agent`, and `command` config entries into your own project

After installation, the `staksmith-install` CLI is also available:

```bash
npx staksmith-install typescript
```

### Option 2: Direct Use

Clone and run OpenCode in the repository:

```bash
git clone https://github.com/hackastak/staksmith
cd staksmith
opencode
```

## Features

### Agents

| Agent | Description |
|-------|-------------|
| build | Primary coding agent |
| planner | Implementation planning |
| architect | Read-only architecture review |
| code-reviewer | Code review |
| security-reviewer | Security analysis |
| tdd-guide | Test-driven development |
| build-error-resolver | Build error fixes |
| e2e-runner | E2E testing |
| doc-updater | Documentation |
| refactor-cleaner | Dead code cleanup |
| go-reviewer | Go code review |
| go-build-resolver | Go build errors |
| database-reviewer | Database optimization |

### Commands

Every skill has a same-named command, so any skill can be run on demand (see [`SKILLS.md`](../SKILLS.md)). These are the main workflow commands:

| Command | Description |
|---------|-------------|
| `/plan` | Create implementation plan |
| `/tdd` | TDD workflow |
| `/code-review` | Review code changes |
| `/security` | Security review |
| `/build-fix` | Fix build errors |
| `/e2e` | E2E tests |
| `/refactor-clean` | Remove dead code |
| `/orchestrate` | Multi-agent workflow |
| `/learn` | Extract patterns |
| `/checkpoint` | Save progress |
| `/verify` | Verification loop |
| `/eval` | Evaluation |
| `/update-docs` | Update docs |
| `/update-codemaps` | Update codemaps |
| `/test-coverage` | Coverage analysis |
| `/setup-pm` | Package manager |
| `/go-review` | Go code review |
| `/go-test` | Go TDD |
| `/go-build` | Go build fix |
| `/rust-review` | Rust code review |
| `/rust-test` | Rust TDD |
| `/rust-build` | Rust build fix |
| `/skill-create` | Generate skills |
| `/instinct-status` | View instincts |
| `/instinct-import` | Import instincts |
| `/instinct-export` | Export instincts |
| `/evolve` | Cluster instincts |
| `/promote` | Promote project instincts |
| `/projects` | List known projects |
| `/harness-audit` | Audit harness reliability and eval readiness |
| `/loop-start` | Start controlled agentic loops |
| `/loop-status` | Check loop state and checkpoints |
| `/quality-gate` | Run quality gates on file/repo scope |
| `/model-route` | Route tasks by model and budget |

### Plugin Hooks

| Hook | Event | Purpose |
|------|-------|---------|
| Prettier | `file.edited` | Auto-format JS/TS |
| TypeScript | `tool.execute.after` | Check for type errors |
| console.log | `file.edited` | Warn about debug statements |
| Notification | `session.idle` | Desktop notification (macOS) |
| PR logger | `tool.execute.after` | Log the PR URL after `gh pr create` |
| Doc file warning | `tool.execute.before` | Warn about non-standard `.md`/`.txt` files |
| Push and long-command reminders | `tool.execute.before` | Review and background-run reminders (`strict` profile only) |
| console.log audit | `session.idle` | Check the files edited in the session |

### Custom Tools

| Tool | Description |
|------|-------------|
| run-tests | Run test suite with options |
| check-coverage | Analyze test coverage |
| security-audit | Dependency, secret, and common-issue scan |
| format-code | Detect the formatter for a file and return its command |
| lint-check | Detect the linter and return its command |
| git-summary | Branch, status, recent commits, and diff stats |

## Hook Event Mapping

OpenCode's plugin system maps to Claude Code hooks:

| Claude Code | OpenCode |
|-------------|----------|
| PreToolUse | `tool.execute.before` |
| PostToolUse | `tool.execute.after` |
| Stop | `session.idle` |
| SessionStart | `session.created` |
| SessionEnd | `session.deleted` |

OpenCode has 20+ additional events not available in Claude Code.

### Hook Runtime Controls

OpenCode plugin hooks honor the same runtime controls used by Claude Code:

```bash
export STAKSMITH_HOOK_PROFILE=standard
export STAKSMITH_DISABLED_HOOKS="pre:bash:tmux-reminder,post:edit:typecheck"
```

- `STAKSMITH_HOOK_PROFILE`: `minimal`, `standard` (default), `strict`
- `STAKSMITH_DISABLED_HOOKS`: comma-separated hook IDs to disable

## Skills

The default OpenCode config loads these staksmith skills via the `instructions` array:

- coding-standards
- backend-patterns
- frontend-patterns
- frontend-slides
- security-review
- tdd-workflow
- strategic-compact
- eval-harness
- verification-loop
- api-design
- e2e-testing

The other skills in `skills/` are not loaded by default, to keep sessions lean. Run one with its command, such as `/article-writing`.

## Configuration

Full configuration in `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "anthropic/claude-sonnet-4-5",
  "small_model": "anthropic/claude-haiku-4-5",
  "plugin": ["./plugins"],
  "instructions": [
    "skills/tdd-workflow/SKILL.md",
    "skills/security-review/SKILL.md"
  ],
  "agent": { /* agent definitions */ },
  "command": { /* command definitions */ }
}
```

## License

MIT
