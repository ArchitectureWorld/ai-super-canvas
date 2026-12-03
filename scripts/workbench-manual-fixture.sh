#!/usr/bin/env bash
set -euo pipefail
{ set +x; } 2>/dev/null
TASK_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$TASK_ROOT"
export PROVENANCE_FIXTURE_MODE=three-service-http
export PROVENANCE_PYTHON=/home/youran/Development/me-system/.worktrees/me-family-identity-agent-integration/.venv/bin/python
export PROVENANCE_NODE24=/home/youran/.local/share/pnpm/store/v11/links/@/node/24.18.0/5cced615583b3d1b896c213253627e49e66c32347d37d2431a3a7b06001fade4/node_modules/node/bin/node
export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$TASK_ROOT/worktrees/me-system/src" TMPDIR=/dev/shm
env -i PATH="/home/youran/.local/bin:$PATH" HOME="$HOME" USER="${USER:-}" LANG="${LANG:-C.UTF-8}" PROVENANCE_FIXTURE_MODE="$PROVENANCE_FIXTURE_MODE" PROVENANCE_PYTHON="$PROVENANCE_PYTHON" PROVENANCE_NODE24="$PROVENANCE_NODE24" PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PYTHONPATH" TMPDIR=/dev/shm /usr/bin/node --import "$TASK_ROOT/worktrees/family-ai-platform/node_modules/tsx/dist/loader.mjs" worktrees/AI-Super-Canvas/scripts/workbench-manual-fixture.mts "$@"
