#!/usr/bin/env bash
# Starts a built status-list-server image and checks that it really serves requests.
#
# Booting is not enough: on start the server loads the libsql native binding and
# runs the database migrations. A GET for an unknown list reads the database, so a
# 404 proves the binding and the migrations work on this CPU architecture. A 500,
# or a container that exits, fails the test. It runs on SQLite, then on PostgreSQL.
#
# Usage: scripts/smoke-test-image.sh <image> [platform]
#   image     image reference to test, for example status-list-server:smoke-arm64
#   platform  optional docker platform, for example linux/arm64
set -euo pipefail

image="${1:?usage: smoke-test-image.sh <image> [platform]}"
platform="${2:-}"
name="sls-smoke-$$"
port="${SMOKE_PORT:-3000}"
unknown_id="00000000-0000-4000-8000-000000000000"

platform_args=()
[[ -n "$platform" ]] && platform_args=(--platform "$platform")

cleanup() {
  docker rm -f -v "$name" "$name-pg" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "::error title=Image smoke test failed::$1" >&2
  echo "--- container logs ---" >&2
  docker logs "$name" >&2 || true
  exit 1
}

check() {
  local database="$1" url="$2" healthy=0 code

  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --network "$name" ${platform_args[@]+"${platform_args[@]}"} \
    -p "127.0.0.1:${port}:3000" \
    -e DATABASE_URL="$url" \
    -e API_KEY=smoke-test \
    -e PORT=3000 \
    -e NODE_ENV=test \
    "$image" >/dev/null

  for _ in $(seq 1 30); do
    if [[ "$(docker inspect -f '{{.State.Running}}' "$name")" != "true" ]]; then
      fail "the container exited before it became healthy"
    fi
    if curl -fsS "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
      healthy=1
      break
    fi
    sleep 1
  done
  [[ "${healthy:-0}" == "1" ]] || fail "/health did not answer within 30 seconds"

  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/status-lists/${unknown_id}")"
  [[ "$code" == "404" ]] || fail "GET /status-lists/<unknown id> returned ${code}, expected 404 (database read failed?)"

  echo "Smoke test passed for ${image} on ${database}: /health is ok and the database answers."
}

docker network create "$name" >/dev/null

check SQLite file:/tmp/smoke.db

docker run -d --name "$name-pg" --network "$name" \
  -e POSTGRES_PASSWORD=smoke-test postgres:18-alpine >/dev/null
for _ in $(seq 1 30); do
  # Over TCP: the image's first-run setup server listens only on a socket.
  docker exec "$name-pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
  sleep 1
done
check PostgreSQL "postgres://postgres:smoke-test@$name-pg:5432/postgres"
