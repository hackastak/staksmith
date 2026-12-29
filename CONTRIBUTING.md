# Contributing to staksmith

Thanks for wanting to contribute! This repo is a community resource for Claude Code users.

## Table of Contents

- [What We're Looking For](#what-were-looking-for)
- [Quick Start](#quick-start)
- [Running Tests](#running-tests)
- [Contributing Skills](#contributing-skills)
- [Contributing Agents](#contributing-agents)
- [Contributing Hooks](#contributing-hooks)
- [Contributing Commands](#contributing-commands)
- [MCP and documentation (e.g. Context7)](#mcp-and-documentation-eg-context7)
- [Cross-Harness Skill Subsets](#cross-harness-skill-subsets)
- [Pull Request Process](#pull-request-process)

---

## What We're Looking For

### Agents
New agents that handle specific tasks well:
- Language-specific reviewers (Python, Go, Rust)
- Framework experts (Django, Rails, Laravel, Spring)
- DevOps specialists (Kubernetes, Terraform, CI/CD)
- Domain experts (ML pipelines, data engineering, mobile)

### Skills
Workflow definitions and domain knowledge:
- Language best practices
- Framework patterns
- Testing strategies
- Architecture guides

### Hooks
Useful automations:
- Linting/formatting hooks
- Security checks
- Validation hooks
- Notification hooks

### Commands
Slash commands that invoke useful workflows:
- Deployment commands
- Testing commands
- Code generation commands

---

## Quick Start

```bash
# 1. Fork and clone
gh repo fork hackastak/staksmith --clone
cd staksmith

# 2. Create a branch
git checkout -b feat/<issue#>-my-contribution

# 3. Add your contribution (see sections below)

# 4. Test locally
cp -r skills/my-skill ~/.claude/skills/  # for skills
# Then test with Claude Code

# 5. Submit PR
git add . && git commit -m "feat: add my-skill" && git push -u origin feat/<issue#>-my-contribution
```

---

## Running Tests

The repo ships a Node test suite covering scripts, hooks, libraries, and CI validators. It runs on plain Node, no extra setup.

```bash
# Full check (format validators + command parity + catalog check + unit tests)
npm test

# Just the unit tests
node tests/run-all.js

# A single test file
node tests/lib/utils.test.js
node tests/hooks/hooks.test.js

# Coverage (enforces 80% lines/functions/branches/statements)
npm run coverage

# Lint (eslint + markdownlint)
npm run lint
```

`npm test` also runs the skill/command/agent/hook validators and the personal-path check, so a green run covers more than the unit tests. There is no hosted CI: run `npm test` and `npm run lint` yourself before opening a PR, and tick both in the PR checklist.

---

## Contributing Skills

Skills are knowledge modules that Claude Code loads based on context.

> **Every skill needs a matching slash command.** In Claude Code skills auto-activate, but in OpenCode a skill is only loaded as passive context and can't be invoked on demand — a same-named command is the portable way to invoke it in either harness. After adding or renaming a skill, run `npm run generate:commands` to create the matching command in both `commands/` (Claude Code) and `.opencode/commands/` + `.opencode/opencode.json` (OpenCode), then commit the generated files. The generator never overwrites hand-authored commands. `npm test` runs `generate-commands.js --check` and fails if any skill is missing its command. Then run `node scripts/ci/skills-catalog.js` to refresh `SKILLS.md`, and add the skill to `skills/README.md`.

### Directory Structure

```
skills/
└── your-skill-name/
    └── SKILL.md
```

### SKILL.md Template

```markdown
---
name: your-skill-name
description: Brief description shown in skill list
category: "Workflow & Meta"   # required by the SKILLS.md catalog, reuse an existing category
origin: staksmith
---

# Your Skill Title

Brief overview of what this skill covers.

## Core Concepts

Explain key patterns and guidelines.

## Code Examples

\`\`\`typescript
// Include practical, tested examples
function example() {
  // Well-commented code
}
\`\`\`

## Best Practices

- Actionable guidelines
- Do's and don'ts
- Common pitfalls to avoid

## When to Use

Describe scenarios where this skill applies.
```

### Skill Checklist

- [ ] Focused on one domain/technology
- [ ] Includes practical code examples
- [ ] Under 500 lines
- [ ] Uses clear section headers
- [ ] Tested with Claude Code

### Example Skills

| Skill | Purpose |
|-------|---------|
| `coding-standards/` | TypeScript/JavaScript patterns |
| `frontend-patterns/` | React and Next.js best practices |
| `backend-patterns/` | API and database patterns |
| `security-review/` | Security checklist |

---

## Contributing Agents

Agents are specialized assistants invoked via the Task tool.

### File Location

```
agents/your-agent-name.md
```

### Agent Template

```markdown
---
name: your-agent-name
description: What this agent does and when Claude should invoke it. Be specific!
tools: ["Read", "Write", "Edit", "Bash", "Grep", "Glob"]
model: sonnet
---

You are a [role] specialist.

## Your Role

- Primary responsibility
- Secondary responsibility
- What you DO NOT do (boundaries)

## Workflow

### Step 1: Understand
How you approach the task.

### Step 2: Execute
How you perform the work.

### Step 3: Verify
How you validate results.

## Output Format

What you return to the user.

## Examples

### Example: [Scenario]
Input: [what user provides]
Action: [what you do]
Output: [what you return]
```

### Agent Fields

| Field | Description | Options |
|-------|-------------|---------|
| `name` | Lowercase, hyphenated | `code-reviewer` |
| `description` | Used to decide when to invoke | Be specific! |
| `tools` | Only what's needed | `Read, Write, Edit, Bash, Grep, Glob, WebFetch, Task`, or MCP tool names (e.g. `mcp__context7__resolve-library-id`, `mcp__context7__query-docs`) when the agent uses MCP |
| `model` | Complexity level | `haiku` (simple), `sonnet` (coding), `opus` (complex) |

### Example Agents

| Agent | Purpose |
|-------|---------|
| `tdd-guide.md` | Test-driven development |
| `code-reviewer.md` | Code review |
| `security-reviewer.md` | Security scanning |
| `build-error-resolver.md` | Fix build errors |

---

## Contributing Hooks

Hooks are automatic behaviors triggered by Claude Code events.

### File Location

```
hooks/hooks.json
```

### Hook Types

| Type | Trigger | Use Case |
|------|---------|----------|
| `PreToolUse` | Before tool runs | Validate, warn, block |
| `PostToolUse` | After tool runs | Format, check, notify |
| `SessionStart` | Session begins | Load context |
| `Stop` | After each response | Cleanup, audit |
| `PreCompact` | Before context compaction | Save state |
| `SessionEnd` | Session ends | Final cleanup |

### Hook Format

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "jq -r '.tool_input.command' | grep -q 'rm -rf /' && { echo '[Hook] BLOCKED: Dangerous command' >&2; exit 2; }; exit 0"
          }
        ],
        "description": "Block dangerous rm commands"
      }
    ]
  }
}
```

### Matcher Syntax

The matcher selects tools by name only:

```text
Bash              one tool
Edit|Write        either tool
mcp__memory__.*   regular expression
*                 every tool
```

To filter on the command or file path, read the JSON on stdin inside the hook (`.tool_input.command`, `.tool_input.file_path`).

### Hook Examples

```json
// Block dev servers outside tmux
{
  "matcher": "Bash",
  "hooks": [{"type": "command", "command": "jq -r '.tool_input.command' | grep -q 'npm run dev' && { echo 'Use tmux for dev servers' >&2; exit 2; }; exit 0"}],
  "description": "Ensure dev servers run in tmux"
}

// Auto-format after editing TypeScript
{
  "matcher": "Edit",
  "hooks": [{"type": "command", "command": "f=$(jq -r '.tool_input.file_path'); case \"$f\" in *.ts|*.tsx) npx prettier --write \"$f\";; esac"}],
  "description": "Format TypeScript files after edit"
}

// Warn before git push
{
  "matcher": "Bash",
  "hooks": [{"type": "command", "command": "jq -r '.tool_input.command' | grep -q 'git push' && echo '[Hook] Review changes before pushing' >&2; exit 0"}],
  "description": "Reminder to review before push"
}
```

### Hook Checklist

- [ ] Matcher is specific (not overly broad)
- [ ] Includes clear error/info messages
- [ ] Uses correct exit codes (`exit 2` blocks, `exit 0` allows, any other code is a non-blocking error)
- [ ] Tested thoroughly
- [ ] Has description

---

## Contributing Commands

Commands are user-invoked actions with `/command-name`.

### File Location

```
commands/your-command.md
```

### Command Template

```markdown
---
description: Brief description shown in /help
---

# Command Name

## Purpose

What this command does.

## Usage

\`\`\`
/your-command [args]
\`\`\`

## Workflow

1. First step
2. Second step
3. Final step

## Output

What the user receives.
```

### Example Commands

| Command | Purpose |
|---------|---------|
| `plan.md` | Implementation planning |
| `tdd.md` | TDD workflow |
| `e2e.md` | E2E testing |

### Status line

The status line is a script pair, not a skill: `scripts/statusline-stoplight/statusline.sh`
renders the line and `scripts/statusline-setup.js` (behind the `/statusline` command) wires it
into `settings.json`. The session hook beside the renderer (`statusline-hook.sh`) owns tab icons
and the working/ready state file.

The stdin payload schema is pinned in `scripts/statusline.schema.md`, verified against a specific
Claude Code version. If Claude Code changes the `statusLine` payload, update that file and the
renderer together, and bump the "verified against" version. The renderer must never exit non-zero;
a crash clobbers the status line. Cover gauge changes in `tests/scripts/statusline-stoplight.test.js`.

---

## MCP and documentation (e.g. Context7)

Skills and agents can use **MCP (Model Context Protocol)** tools to pull in up-to-date data instead of relying only on training data. This is especially useful for documentation.

- **Context7** is an MCP server that exposes `resolve-library-id` and `query-docs`. Use it when the user asks about libraries, frameworks, or APIs so answers reflect current docs and code examples.
- When contributing **skills** that depend on live docs (e.g. setup, API usage), describe how to use the relevant MCP tools (e.g. resolve the library ID, then query docs) and point to the `documentation-lookup` skill or Context7 as the pattern.
- When contributing **agents** that answer docs/API questions, include the Context7 MCP tool names (e.g. `mcp__context7__resolve-library-id`, `mcp__context7__query-docs`) in the agent's tools and document the resolve → query workflow.
- **mcp-configs/mcp-servers.json** includes a Context7 entry; users enable it in their harness (e.g. Claude Code, Cursor) to use the documentation-lookup skill (in `skills/documentation-lookup/`) and the `/docs` command.

---

## Cross-Harness Skill Subsets

staksmith ships skill subsets for other harnesses:

- **Codex:** `.agents/skills/` — Codex loads each skill directory here. Interface metadata lives in the skill's own `agents/openai.yaml`.
- **Cursor:** `.cursor/skills/` — a subset of skills is bundled for Cursor.

When you **add a new skill** that should be available on Codex or Cursor:

1. Add the skill under `skills/your-skill-name/` as usual.
2. If it should be available on **Codex**, add it to `.agents/skills/` (copy the skill directory), give it an `agents/openai.yaml`, and list it in `.codex/AGENTS.md`.
3. If it should be available on **Cursor**, add it under `.cursor/skills/` per Cursor's layout.

Check existing skills in those directories for the expected structure. Keeping these subsets in sync is manual; mention in your PR if you updated them.

---

## Pull Request Process

### 1. PR Title Format

Same as a commit message: one line, `type: lower-case summary`, no scope.

```
feat: add rust-patterns skill
fix: update React patterns
docs: improve contributing guide
```

Types: `feat`, `fix`, `refactor`, `docs`, `style`, `test`, `chore`, `perf`, `ci`, `build`, `revert`.

### 2. PR Description

GitHub fills in [the template](.github/PULL_REQUEST_TEMPLATE.md): the issue it closes (`Closes #<n>`), a summary, and a checklist. If users will notice the change, add a line under `Unreleased` in [CHANGELOG.md](CHANGELOG.md).

### 3. Review Process

1. Maintainers review within 48 hours
2. Address feedback if requested
3. Once approved, merged to main

---

## Guidelines

### Do
- Keep contributions focused and modular
- Include clear descriptions
- Test before submitting
- Follow existing patterns
- Document dependencies

### Don't
- Include sensitive data (API keys, tokens, paths)
- Add overly complex or niche configs
- Submit untested contributions
- Create duplicates of existing functionality

---

## File Naming

- Use lowercase with hyphens: `python-reviewer.md`
- Be descriptive: `tdd-workflow.md` not `workflow.md`
- Match name to filename

---

## Questions?

- **Issues:** [github.com/hackastak/staksmith/issues](https://github.com/hackastak/staksmith/issues)
- **X/Twitter:** [@hackastak](https://x.com/hackastak)

---

Thanks for contributing! Let's build a great resource together.
