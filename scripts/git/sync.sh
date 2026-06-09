#!/usr/bin/env bash
# Rebase on upstream, then push the current branch (setting upstream if needed).
set -euo pipefail
branch="$(git branch --show-current)"
if [ -z "$branch" ]; then
  echo 'detached HEAD — checkout a branch first' >&2
  exit 1
fi
git pull --rebase --autostash
if git rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1; then
  git push
else
  git push -u origin "$branch"
fi
