#!/bin/sh
set -eu

cd "$(dirname "$0")/../.."
: "${MEZOL_SERVING_ROOT:?Set MEZOL_SERVING_ROOT to a checkout of the national reader in the integration lock}"
: "${MEZOL_SERVING_PYTHON:?Set MEZOL_SERVING_PYTHON to an absolute Python interpreter with the national requirements installed}"
mz_fixture_revision="$(node -p "require('./docs/backend-v0.7/integration-lock.json').national_revision")"
mz_found_revision="$(git -C "$MEZOL_SERVING_ROOT" rev-parse HEAD)"
if [ "$mz_found_revision" != "$mz_fixture_revision" ]; then
  printf 'The national checkout must be at %s. Found %s.\n' "$mz_fixture_revision" "$mz_found_revision" >&2
  exit 1
fi

mz_workspace="$(mktemp -d "${TMPDIR:-/tmp}/mezol-frontend-local.XXXXXX")"
mz_api_port="${MEZOL_FIXTURE_API_PORT:-4396}"
PYTHONPATH="$MEZOL_SERVING_ROOT" "$MEZOL_SERVING_PYTHON" scripts/build-backend-fixture.py "$mz_workspace/demo"
HOST=127.0.0.1 PORT="$mz_api_port" DATA_DIR="$mz_workspace/private" \
  MEZOL_NATIONAL_SHOPPING=1 MEZOL_SERVING_DATA_KIND=synthetic_fixture \
  MEZOL_SERVING_STORAGE="$mz_workspace/demo/storage.json" MEZOL_SERVING_AT=2026-12-08T08:00:00Z \
  node server.mjs &
mz_api_pid=$!
trap 'kill "$mz_api_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export MEZOL_E2E_FIXTURE_FILE="$mz_workspace/demo/fixture.json"
printf 'Isolated catalog map for browser QA: %s\n' "$MEZOL_E2E_FIXTURE_FILE"
MEZOL_API_UPSTREAM="http://127.0.0.1:$mz_api_port" MEZOL_FRONTEND_MODE=fixture npm --prefix frontend run dev
