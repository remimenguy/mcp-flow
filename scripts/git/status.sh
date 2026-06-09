#!/usr/bin/env bash
# Concise status: branch + short status, then the last 5 commits.
set -euo pipefail
git status --short --branch
echo '---'
git log -5 --oneline
