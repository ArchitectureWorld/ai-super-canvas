#!/usr/bin/env bash
set -euo pipefail
# Local synthetic demo only; existing test containers and dependencies are reused.
canvas_repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
fixture_root=$(cd -- "$canvas_repo/../.." && pwd -P)
if [[ "$fixture_root" != /home/youran/Documents/Codex/2026-10-08/task ]]; then
  echo 'This isolated demo is pinned to the authorized 2026-10-08 task workspace.' >&2
  exit 1
fi
family_node=/usr/bin/node
if [[ "$("$family_node" -p "process.versions.node.split('.')[0]")" != 22 ]]; then
  echo 'Family fixture requires the existing Node 22 runtime; Canvas uses its separate Node 24 runtime.' >&2
  exit 1
fi
export PROVENANCE_FIXTURE_MODE=three-service-http
export PROVENANCE_PYTHON=/home/youran/Development/me-system/.worktrees/me-family-identity-agent-integration/.venv/bin/python
export PROVENANCE_NODE24=/home/youran/.local/share/pnpm/store/v11/links/@/node/24.18.0/5cced615583b3d1b896c213253627e49e66c32347d37d2431a3a7b06001fade4/node_modules/node/bin/node
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="$fixture_root/fixtures/me-compatible-source/src"
export TMPDIR=/dev/shm
for path in "$PROVENANCE_PYTHON" "$PROVENANCE_NODE24" "$PYTHONPATH" "$canvas_repo/apps/web/.next/BUILD_ID"; do
  [[ -e "$path" ]] || { echo "Missing existing demo prerequisite: $path" >&2; exit 1; }
done
cd -- "$fixture_root"
if [[ $# -eq 0 ]]; then set -- --manual 900 --single-repository; fi
exec "$family_node" --import "$fixture_root/worktrees/family-real-broker-results/node_modules/tsx/dist/loader.mjs" "$canvas_repo/scripts/workbench-production-compatible-fixture.mts" "$@"
