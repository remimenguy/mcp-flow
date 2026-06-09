#!/usr/bin/env bash
# Undo the last commit but keep the changes staged. Non-destructive.
set -euo pipefail
git reset --soft HEAD~1
echo 'Last commit undone; changes kept staged.'
