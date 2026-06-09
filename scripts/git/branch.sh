#!/usr/bin/env bash
# Create and switch to a new branch. Usage: npm run git:branch -- <name>
set -euo pipefail
name="${1:-}"
if [ -z "$name" ]; then
  echo 'usage: npm run git:branch -- <branch-name>' >&2
  exit 2
fi
git switch -c "$name"
