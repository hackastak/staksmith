# Own the checks, not the guidance

**Status:** Experiment, opened 2026-12-16. Tracking issue: [#94](https://github.com/hackastak/staksmith/issues/94). Nothing here is a settled decision until #94 closes with a go/no-go.

## The hypothesis

Staksmith ships two kinds of things:

- **Guidance** tells the agent how to work: skills, agent prompts, rules, workflows, reminder hooks.
- **Checks** decide whether the work is acceptable, whatever the agent thinks: hooks that block, gates that fail, verifiers that compare against an outside reference.

The hypothesis is that **guidance loses value as models improve, while checks and permissions do not.** If that holds, Staksmith's durable value is:

1. **Encoded-preference skills:** conventions no model learns from training data (vault structure, house ADR standard, commit rules, writing grounding, the second-brain loop).
2. **Checks the agent cannot skip or edit.**

**Capability-uplift skills** (generic TDD, review, debugging, design methods) are then temporary. They get evaluated per model and deleted when they stop paying.

## Why we think this might be true

All secondhand, unverified until we reproduce something similar on our own work:

| Source | Finding |
|--------|---------|
| Microsoft Freehand (Dec 2026) | One bash tool and a ~200-word prompt beat official harnesses by +5.1 points at 49% lower cost on frontier models. Adding Codex's prompt + 22 tools back in lowered scores 2.5–3.8 points and raised cost 53–68%. Weaker models still did better with the official harnesses. |
| SkillsBench | Compact skills +19pp, standard +21.5pp, comprehensive +0.7pp. Agent-written skills scored 8–12pp below no skill. |
| gstack head-to-head | 1,320 sessions on 99 bugs + 60 security fixes: no community pack clearly beat no pack. |
| SWE-Skills-Bench | 39 of 49 public skills produced zero pass-rate change; 3 made things worse. |
| Anthropic | Capability-uplift skills "may become less necessary as models improve"; encoded-preference skills keep their value. The Claude Code team removed ~20% of system prompts after one model upgrade. |
| Matt Pocock v1.3.0 | Deleted `resolving-merge-conflicts`: the agent no longer needs it. |

The rule that defines a real check comes from the Claude Code team: **if a change can modify the check that judges it, the check is broken.**

## Where Staksmith stands (baseline, 2026-12-16)

- 129 skills, 22 agents, no type tags.
- ~19 registered hooks. One can block (`pre:insaits-security`, behind a flag). `post:quality-gate`, `post:edit:typecheck` and `post:edit:format` report but never block. `tmux-reminder`, `git-push-reminder`, `doc-file-warning` and `suggest-compact` are reminders, which is guidance in hook form. `git-guardrails` is opt-in.
- Nothing protects the judge: an agent can edit the tests, review rules or CI config that grade its own change.

## How we test it

See #94 for the checklist. In short:

1. **Pilot eval:** `tdd-workflow` (uplift) with vs without, on the current model, on 5–10 real tasks, graded and token-tracked. Same with one preference skill as a control.
2. **Trigger-rate check** on the review family.
3. **Tag every skill** `uplift | preference | mixed`.
4. **Classify every hook** as check (blocks), sensor (reports) or reminder.

**Go** if the uplift skill shows no meaningful gain (under ~3 points, or a gain that costs more tokens than it is worth) while the control helps. **No-go** if uplift skills still measurably help; re-run on the next model upgrade.

## What changes if it is a go

- Prune or rewrite uplift skills that fail eval (#25, #54).
- Protect the judge: flag or block edits to tests, review criteria and CI config in the change being judged (#88, #89).
- Turn repeated mistakes into checks, not new prose (#15, #16).
- Move `quality-gate` and typecheck toward blocking where safe; add mutation testing to catch weak agent-written tests (#17, #93).
- Reframe the README and catalog around "checks your agent can't skip" plus the convention skills.

## What does not change either way

- Vault and convention skills stay. They are the encoded-preference core.
- Security and permission hooks stay and grow.
- Skills still exist; they get smaller and earn their place by eval.

## Result

_Not yet run. Record the pilot numbers, the go/no-go, and the reasoning here before closing #94._
