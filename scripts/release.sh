#!/usr/bin/env bash
# Release workflow: verify, bump version, tag, push, and (optionally) publish.
# Usage: npm run release -- <patch|minor|major> [--publish]
# npm publish is gated: without --publish it only runs a dry run.
set -euo pipefail

level="${1:-patch}"
publish="no"
for arg in "$@"; do
  if [ "$arg" = "--publish" ]; then publish="yes"; fi
done

case "$level" in
  patch|minor|major) ;;
  *) echo 'usage: npm run release -- <patch|minor|major> [--publish]' >&2; exit 2 ;;
esac

if [ -n "$(git status --porcelain)" ]; then
  echo 'Working tree is dirty; commit or stash before releasing.' >&2
  exit 1
fi

here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/verify.sh"

npm version "$level" -m 'release: v%s'
git push --follow-tags

if [ "$publish" = "yes" ]; then
  npm publish
else
  echo 'Skipping npm publish (pass -- --publish to publish for real). Dry run:'
  npm publish --dry-run
fi
