# GitHub-tracked projects: the tracker convention

This is the single definition of how a vault project says "my backlog is GitHub Issues". Skills that
need to know where a project's open work lives (`what-next`, `backlog-review`, `setup-hackastak`)
link here and call the resolver. They do not restate the rules.

## The signal

A project's **overview note** is `1. Projects/<Project>/<Project>.md` in the vault. Its frontmatter
is the source of truth:

```yaml
---
issues: hackastak/stakdash   # owner/repo; presence = GitHub-tracked
repo_path: ~/Developer/stakdash
---
```

- **`issues:`**: the GitHub `owner/repo` that holds the backlog. If the key is present and non-empty,
  the project is **GitHub-tracked**. If it is absent, the project uses the **vault** backlog
  (`Backlog.md` and similar notes in the project folder).
- **`repo_path:`**: optional. The local checkout. A leading `~` expands to `$HOME`.

The `- **Backlog: [GitHub Issues](…)**` line under **References** stays as the human-readable
pointer, but skills key off the frontmatter. A GitHub-tracked overview note holds context and
history only, with no todos. Start new notes from [`project-overview.md`](project-overview.md).

## The resolver

```bash
skills/setup-hackastak/scripts/resolve-tracker.sh <project-name>
```

It prints one JSON object:

```json
{
  "project_dir": "/…/My_Notes/1. Projects/Stakdash",
  "overview_note": "/…/My_Notes/1. Projects/Stakdash/Stakdash.md",
  "tracker": "github",
  "repo": "hackastak/stakdash",
  "repo_path": "/Users/you/Developer/stakdash"
}
```

- The project folder is matched **case-insensitively** (`stakdash` → `Stakdash/`), the same way
  `what-next` and `backlog-review` match folders. The overview note's filename is matched the same way.
- `tracker` is `"vault"` when there is no overview note or no `issues:` key. Missing values are
  `null`.
- If no project folder matches, the script exits non-zero and prints the error on stderr, with
  nothing on stdout. The calling skill decides whether to widen the search or ask the user.
- The vault root is `$VAULT_PATH`, defaulting to `~/Developer/My_Notes`. Requires `jq`.

Callers branch on `tracker`: for `github`, read and write issues with `gh … --repo "$repo"`; for
`vault`, use the project folder's backlog notes.
