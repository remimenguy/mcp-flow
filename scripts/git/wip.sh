#!/usr/bin/env bash
# Quick checkpoint commit of all current changes. Usage: npm run git:wip [-- "label"]
set -euo pipefail
git add -A
git commit -m "${1:-wip}"
