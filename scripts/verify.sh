#!/usr/bin/env bash
# The green gate: typecheck, tests, and build must all pass.
set -euo pipefail
npm run typecheck
npm test
npm run build
echo '✓ verify passed (typecheck + test + build)'
