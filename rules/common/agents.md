# Agent Orchestration

## Available Agents

Located in `~/.claude/agents/`:

| Agent | Purpose | When to Use |
|-------|---------|-------------|
| planner | Implementation planning | Complex features, refactoring |
| architect | Read-only architecture review | Reviewing an existing design |
| tdd-guide | Test-driven development | New features, bug fixes |
| code-reviewer | Code review | After writing code |
| security-reviewer | Security analysis | Before commits |
| build-error-resolver | Fix build errors | When build fails |
| e2e-runner | E2E testing | Critical user flows |
| refactor-cleaner | Dead code cleanup | Code maintenance |
| doc-updater | Documentation | Updating docs |
| rust-reviewer | Rust code review | Rust projects |
| python-reviewer | Python code review | Python projects |
| go-reviewer | Go code review | Go projects |
| cpp-reviewer | C++ code review | C++ projects |
| database-reviewer | PostgreSQL/Supabase review | Schema design, query optimization |
| performance-reviewer | Performance review | Hot paths, slow code, scaling concerns |
| go-build-resolver / rust-build-resolver / cpp-build-resolver | Language build errors | When that language's build fails |
| docs-lookup | Library and API docs via Context7 | Setup and API questions |
| chief-of-staff | Communication triage and drafts | Email, Slack, LINE, Messenger |
| loop-operator | Autonomous loop execution | Running and monitoring loops |
| harness-optimizer | Harness config tuning | Reliability, cost, throughput |

## Immediate Agent Usage

No user prompt needed:
1. Complex feature requests - Use **planner** agent
2. Code just written/modified - Use **code-reviewer** agent
3. Bug fix or new feature - Use **tdd-guide** agent
4. Architectural decision - Use the `codebase-design` skill. The **architect** agent only reviews

## Parallel Task Execution

ALWAYS use parallel Task execution for independent operations. One writer per worktree, branch, or file. Do not share a mutable target across parallel agents ([Separate Before Serializing Shared State](./coding-style.md#separate-before-serializing-shared-state)). That is a rule, not a skill.

```markdown
# GOOD: Parallel execution
Launch 3 agents in parallel:
1. Agent 1: Security analysis of auth module
2. Agent 2: Performance review of cache system
3. Agent 3: Type checking of utilities

# BAD: Sequential when unnecessary
First agent 1, then agent 2, then agent 3
```

## Multi-Perspective Analysis

For complex problems, use split role sub-agents:
- Factual reviewer
- Senior engineer
- Security expert
- Consistency reviewer
- Redundancy checker
