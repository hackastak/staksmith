# Continuous Learning v2 Spec

This document captures the v2 continuous-learning architecture:

1. Hook-based observation capture
2. Background observer analysis loop
3. Instinct scoring and persistence
4. Evolution of instincts into reusable skills/commands

Primary implementation lives in:
- `skills/continuous-learning-v2/` (observation hook in `hooks/observe.sh`, background observer in `agents/`, instinct CLI in `scripts/`)

Observation capture is opt-in. Since 1.0.6 the plugin no longer registers the observe hooks, so follow the hook setup in the skill's `SKILL.md` to turn it on.

Use this file as the stable reference path for docs.
