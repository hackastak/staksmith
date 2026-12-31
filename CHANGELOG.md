# Changelog

## Unreleased

- **Junior handover readiness**: `/junior-ready` reads repo docs/code/tests/CI, the configured issue tracker and optional project vault notes, then reports a readiness verdict, ownership for every open issue, ordered junior scope, senior checkpoints and ranked gaps. Read-only, with cited evidence and explicit handling of missing sources or an empty backlog.

- **Commit scan**: `scripts/commit-scan/` adds a `pre-commit` hook that blocks a commit when the staged changes contain secrets (using gitleaks), email addresses, home folder paths, internal hosts, or terms from your private blocklist. Exceptions go in `.commit-scan.json`. It also checks commit messages and PR text on request.
- **Commit bypass blocker, on by default**: Claude Code now refuses `git commit --no-verify` and `-n`, and commands that change `core.hooksPath`. This also stops it from setting up Husky by hand. Turn it off by adding `pre:bash:no-verify-block` to `STAKSMITH_DISABLED_HOOKS`.
- **Factory runner**: `scripts/factory/factory.js` takes a GitHub issue through a sandboxed build, the repo's own checks and a separate review. With `--dry-run` it stops with a proposed commit message, PR text and diff, and never commits, pushes or writes to GitHub. macOS only.
- **Factory live mode**: `factory run <repo> <issue>` without `--dry-run` commits the exact change that passed to a new `factory/` branch, pushes it and opens a PR, then reads the PR back and checks it. Every job, dry runs included, now runs the commit scan on the change and the commit and PR text, and a read-only security review: critical and high findings go back to the build once, lower ones stay in the job record. A job may add lines to an existing test file, and `.commit-scan.json` is protected. A live run needs the `factory` label, refuses an issue that already has a factory branch or an open PR, and labels the issue `needs-human` without a comment when it stops.
- **Factory runs on staksmith**: `staksmith` is now in `scripts/factory/repos.json`. Its checks skip the factory and commit-scan tests, so jobs can't change the code those cover. `node tests/run-all.js` accepts `--skip=<path>`.
- **Commit and PR message validator**: `scripts/factory/lint-message.js` checks for one-line `type: summary` commits, and for PR titles, bodies and attribution lines.
- **GitHub-tracked vault projects**: `setup-hackastak` defines how a vault project records that its backlog is GitHub Issues, with a `resolve-tracker.sh` script and an overview-note template.
- **Status line fix**: looking up the current PR uses far fewer GitHub requests, runs one lookup at a time, and still finds fork and closed PRs.
- **`code-to-docs-sync` fix**: `sync-docs.sh` no longer replaces a doc with a placeholder comment; items without a real fix are skipped. The skill now says the script writes without asking, and auto-commits have no `Co-Authored-By` line.
- **`code-to-docs-sync` cache guard**: analysis results now carry a schema version, and `sync-docs.sh` rejects stale caches instead of silently skipping legacy entries.
- **Surgical Changes rule**: `rules/common/coding-style.md` and its Cursor copy now say to touch only what the task needs, trace every changed line back to the request, and report unrelated problems instead of fixing them.
- **Installer fix**: `install.sh` is now executable, so `./install.sh` works as documented.
- **Lint**: `npm run lint` passes again. Broken nested code blocks in `package-product` and `product-pipeline` are fixed.
- **Docs**: corrected against the code across the repo. The main fixes: removed skills and commands are no longer listed, rules are copied as whole directories so files don't overwrite each other, hook examples use matchers and exit codes that work, and the npm package is described as not published yet. `CUSTOM_SKILLS.md` gains `book-notes`, `digest`, `project-triage` and `reflect`. This changelog gains entries that were missing from 1.0.1 to 1.0.6.
- **OpenCode version**: `.opencode/package.json` and `.opencode/index.ts` said 1.0.3 and now match the other manifests.

## 1.0.6 - 2026-12-10

- **Removed the continuous-learning observe hooks** (`pre:observe` / `post:observe`) from `hooks/hooks.json`. They ran `observe.sh` on every tool call in every session and were breaking skill runs. `continuous-learning-v2` still works: turn observation on yourself by following the hook setup in its `SKILL.md`.
- **New vault skills**: `digest` (sorts saved clippings into verdicts) and `project-triage` (Finish Line Test plus a four-burner WIP cap), each with its generated command and catalog entries.
- **Decision log (beta)**: decisions are now recorded with a cross-harness CLI (`scripts/log-decision.js`) instead of a session-end hook.
- **Issues workflow**: the backlog moved to GitHub Issues, with issue and PR templates, a `CODEOWNERS` file, and the workflow documented in the README.
- **Untrusted content**: skills that process web pages and clippings now treat the ingested content as data, not instructions.

## 1.0.5 - 2026-11-15

Continued the stocktake prune with Tier 4 — the domain-dependent skills that only earn their place if you do the work (138 → 125 skills):

- **Removed 13 skills** across three groups: fundraising (`investor-materials`, `investor-outreach`), the video/story channel (`story-ideas`, `story-pipeline`, `story-script`, `crosspost`, `content-engine`), and narrow stacks not shipped on (`clickhouse-io`, `foundation-models-on-device`, `liquid-glass-design`, `x-api`, `bun-runtime`, `nextjs-turbopack`). Each dropped its paired command and `.opencode/commands/` mirror; 12 `.agents/` + `.cursor/` mirror dirs were removed too.
- **Kept the vault→Gumroad monetization pipeline**: `product-ideas` → `package-product` → `product-pipeline`, plus the `money` revenue advisor. These were initially swept up in the Tier 4 cut, then kept once it was clear they form one load-bearing workflow rather than independent residue — cutting part of a find→make→sell trilogy orphans the rest.
- **Manifest cascade**: cutting `crosspost` + `x-api` emptied the `social-distribution` install module (`paths` requires `minItems: 1`), so the module, its `capability:social` component, and its references in the `research` + `full` profiles were removed; the one test exercising that dependency was retargeted to an equivalent still-valid pair.
- **Scrubbed every trailing reference** to the cut skills across all surfaces: install manifests, `opencode.json`, the generated and hand-maintained catalogs (`SKILLS.md`, `CUSTOM_SKILLS.md`, `skills/README.md`, `configure-staksmith`), the `.codex`/`.opencode` listings, ops scripts, and see-also bullets in kept skills.

## 1.0.4 - 2026-11-14

Added a set of review, investigation and vault skills, then pruned the skill set back to what the work actually uses, from a usage + provenance stocktake (157 → 138 skills):

- **New review and investigation skills**: `interrogate` (adversarial review by one reviewer per model), `blast-radius`, `why`, `how`, `arena`, and `unslop`.
- **New vault and tracking skills**: `reflect` and `book-notes`, plus `show-me-your-work`, a decision trail for unattended runs.
- **Status line replaced** with the stoplight bar (`scripts/statusline-stoplight/`), including a Pi extension. The old `scripts/statusline.js` is gone; run `/statusline` again to refresh an existing install.
- **Stronger rules**: `rules/common/` now covers proving the real artifact works, fixing root causes, testing the premise after repeated failed fixes, explaining a number before acting on it, and designing the data shape first.
- **Skill upgrades**: `/resume-session` can catch you up on this chat or across recent ones, `tdd-workflow` has a gate for when to skip a test, `brainstorming` restates intent first, `codebase-design` sketches usage first and says when to scrap a shape, and `coding-standards` includes TypeScript best practices.
- **`architect` agent is now read-only**. It reviews an existing design; designing belongs to `codebase-design`.
- **Blog skills**: added an Engineering Leadership pillar and a firsthand point-of-view check, and publishing is Medium only.
- **`draft-commit`** never adds attribution trailers.
- **Script fix**: the `code-to-docs-sync` and `vault-to-code-bridge` scripts no longer stop early when a counter is zero.
- **Removed 19 skills**: unadopted community-port residue, redundant siblings, and a dead domain (Laravel — no PHP in any target repo). Cut `architect`, `batch-grill-me`, `benchmark-checklist`, `correct`, `create-verification-skill`, `create-formal-verification-skill`, `data-scraper-agent`, `exa-search`, `grill-with-docs`, `iterative-retrieval`, `laravel-patterns`, `laravel-security`, `laravel-tdd`, `laravel-verification`, `market-research`, `skill-auto-extractor`, `skill-builder`, `team-builder`, `technical-writing`.
- **Kept 5 candidates that turned out load-bearing**: `how`, `why`, `arena`, `continuous-learning` (v1), and `prompt-optimizer` are depended on by kept skills or hooks, so they stayed.
- **Scrubbed every trailing reference** to the cut skills across all surfaces: the `commands/`, `.opencode/`, `.cursor/`, `.codex/`, and `.agents/` mirrors, install manifests, generated and hand-maintained catalogs (`SKILLS.md`, `CUSTOM_SKILLS.md`, `configure-staksmith`), the `ask-hackastak` router, rules, agent prompts, and ops scripts. Repointed the surviving `architect` agent and `perf-review` at where the cut skills' content now lives.
- **Hook test fix**: `detect-project` hook test now runs in a non-login shell to match how `hooks.json` invokes `observe.sh`, removing a macOS-only spurious failure.

## 1.0.3 - 2026-09-17

Every skill is now invocable as a slash command in both harnesses:

- **Skill→command parity**: generated a same-named command for all 142 skills in `commands/` (Claude Code) and `.opencode/commands/` + `.opencode/opencode.json` (OpenCode). In OpenCode a skill is otherwise only loaded as passive context, so a command is the portable way to invoke it on demand.
- **`generate-commands` script**: `scripts/ci/generate-commands.js` (`npm run generate:commands`) creates the matching command for any skill that lacks one, in either or both surfaces. It never overwrites hand-authored commands and is idempotent.
- **CI enforcement**: `npm test` now runs `generate-commands.js --check` and fails if any skill is missing its command, so parity stays true as skills are added.
- **Codex**: added a `staksmith` repo-guidance skill to `.agents/skills/`.
- **Tests**: added tests for the custom skills, which also fixed bugs in the `skill-auto-extractor` history scan.

## 1.0.2 - 2026-09-11

Ported two workflow-discipline skills from the superpowers plugin and added a verification gate:

- **brainstorming**: pre-implementation gate that explores intent, requirements, and design, and requires explicit approval before any code. Architectural path hands off to `to-spec`.
- **receiving-code-review**: technical rigor for inbound review feedback, the counterpart to the outbound review family.
- **development-workflow rule**: added an "Evidence Before Completion" Iron Law (no completion claims without fresh verification), surfaced in the `/verify` command.
- **CUSTOM_SKILLS.md**: a hand-written reference for the skills built for Staksmith.

## 1.0.1 - 2026-08-19

New review and workflow skills, a large prune, and skill refinements:

- **Review skills**: `audit-codebase` (fans out the specialist reviewers over a whole repo), `security-scan` (with license and SBOM checks), `perf-review` with a `performance-reviewer` agent, `test-audit`, and `a11y-review`.
- **Workflow skills**: `sdd-workflow` with `/sdd`, `handoff`, `quick-note`, `setup-hackastak`, and the `ask-hackastak` router.
- **Status line**: an opt-in Claude Code status line, set up with `/statusline`.
- **SKILLS.md**: a catalog of every skill, command and agent, generated from frontmatter.
- **Removed 24 skills** and the commands and config tied to them: the Django set (`django-patterns`, `django-security`, `django-tdd`, `django-verification`), the logistics and operations set (`carrier-relationship-management`, `customs-trade-compliance`, `energy-procurement`, `inventory-demand-planning`, `logistics-exception-management`, `production-scheduling`, `quality-nonconformance`, `returns-reverse-logistics`), and `ai-first-engineering`, `autonomous-loops`, `claude-devfleet`, `compose-multiplatform-patterns`, `dmux-workflows`, `fal-ai-media`, `frontend-slides`, `nanoclaw-repl`, `nutrient-document-processing`, `ralphinho-rfc-pipeline`, `video-editing`, `videodb`. Codex and Cursor copies of some of these remain.
- **Removed** the AgentShield integration and the ported marketing guides.
- **`/code-review`** now runs the `code-review` skill. The older command of the same name was retired.
- **Orchestrator fix**: worktree workers with matching names no longer collide, and launcher aliases are safe to use in a shell.
- **weekly-momentum-report**: discover scanned repos from the weekly note, so the
  report covers whatever projects the note references rather than a hardcoded list.
- **quick-note**: drop the redundant approval step; no project scope for vault-level notes.
- **draft-commit**: remove scope addition.
- Validate doc catalog counts only where documented.

## 1.0.0 - 2026-07-31

First stable release of Staksmith as a Claude Code plugin: a curated collection of
agents, skills, commands, hooks, and rules for agent-assisted software development.

Everything published before this release was a beta iteration. This is the baseline
the versioning going forward is measured against.
