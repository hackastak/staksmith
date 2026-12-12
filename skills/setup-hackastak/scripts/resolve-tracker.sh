#!/usr/bin/env bash
# resolve-tracker.sh - Say where a vault project's backlog lives.
#
# Usage: resolve-tracker.sh <project-name>
#
# Finds `1. Projects/<Project>/` in the vault (case-insensitive), reads the
# overview note `<Project>.md` and prints one JSON object:
#   {"project_dir", "overview_note", "tracker": "github"|"vault", "repo", "repo_path"}
#
# tracker is "github" when the overview note's frontmatter has an `issues:` key
# (owner/repo), and "vault" otherwise. Missing values are null.
# Convention: ../github-tracked-projects.md
#
# Env: VAULT_PATH (default ~/Developer/My_Notes). Requires jq.

set -euo pipefail

usage() { echo "Usage: resolve-tracker.sh <project-name>" >&2; exit 2; }

[[ $# -eq 1 && -n "$1" ]] || usage
command -v jq >/dev/null 2>&1 || { echo "Error: jq is required" >&2; exit 1; }

NAME="$1"
VAULT="${VAULT_PATH:-$HOME/Developer/My_Notes}"
VAULT="${VAULT/#\~/$HOME}"
PROJECTS="$VAULT/1. Projects"

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# First entry in $1 whose basename matches $2 case-insensitively.
# Compares strings rather than using find -iname, so glob characters in a
# project name are matched literally. $3 is "d" (directory) or "f" (file).
match_ci() {
  local dir="$1" want kind="$3" entry
  want="$(lower "$2")"
  for entry in "$dir"/*; do
    [[ -e "$entry" ]] || continue
    if [[ "$kind" == d && ! -d "$entry" ]] || [[ "$kind" == f && ! -f "$entry" ]]; then
      continue
    fi
    if [[ "$(lower "$(basename "$entry")")" == "$want" ]]; then
      printf '%s' "$entry"
      return 0
    fi
  done
  return 1
}

# Value of a top-level key inside the leading `---` frontmatter block.
# Strips CR, trailing `# comment`, surrounding whitespace and quotes.
frontmatter_value() {
  local file="$1" key="$2"
  awk -v key="$key" '
    { sub(/\r$/, "") }
    NR == 1 { if ($0 != "---") exit; next }
    $0 == "---" { exit }
    index($0, key ":") == 1 {
      v = substr($0, length(key) + 2)
      sub(/[ \t]+#.*$/, "", v)
      gsub(/^[ \t]+|[ \t]+$/, "", v)
      if (v ~ /^".*"$/ || v ~ /^\x27.*\x27$/) v = substr(v, 2, length(v) - 2)
      print v
      exit
    }
  ' "$file"
}

project_dir="$(match_ci "$PROJECTS" "$NAME" d)" || {
  echo "Error: no project folder matching '$NAME' under $PROJECTS" >&2
  exit 1
}

overview_note="$(match_ci "$project_dir" "$(basename "$project_dir").md" f || true)"
repo=""
repo_path=""
if [[ -n "$overview_note" ]]; then
  repo="$(frontmatter_value "$overview_note" issues)"
  repo_path="$(frontmatter_value "$overview_note" repo_path)"
  repo_path="${repo_path/#\~/$HOME}"
fi

tracker=vault
[[ -n "$repo" ]] && tracker=github

jq -n \
  --arg project_dir "$project_dir" \
  --arg overview_note "$overview_note" \
  --arg tracker "$tracker" \
  --arg repo "$repo" \
  --arg repo_path "$repo_path" \
  '{
    project_dir: $project_dir,
    overview_note: (if $overview_note == "" then null else $overview_note end),
    tracker: $tracker,
    repo: (if $repo == "" then null else $repo end),
    repo_path: (if $repo_path == "" then null else $repo_path end)
  }'
