#!/usr/bin/env bash
# Stage everything and commit. Usage: npm run git:save -- "commit message"
set -euo pipefail
msg="${1:-}"
if [ -z "$msg" ]; then
  echo 'usage: npm run git:save -- "commit message"' >&2
  exit 2
fi
git add -A
git commit -m "$msg"
