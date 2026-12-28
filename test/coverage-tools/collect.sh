#!/bin/bash
#collect the coverage of the WHEEL servers after the E2E tests and write the report (coverage-tools/README.md)
#run in test/ while the containers started with compose.coverage.yml are still running:
#  bash coverage-tools/collect.sh
#the client coverage is already in coverage-output/client (written by client.sh and the E2E tests)
cd "$(dirname "$0")/.." || exit 1
COMPOSE="docker compose -f compose.yml -f compose.coverage.yml"
for container in wheel wheel_auth; do
  [ -n "$(docker ps -q -f name="^${container}$")" ] || continue
  #ask the server to write its coverage (coverage-tools/flushOnSignal.cjs)
  docker exec "${container}" sh -c 'kill -USR2 $(cat /wheel-coverage/server/wheel.pid)' || continue
done
sleep 5
for container in wheel wheel_auth; do
  [ -n "$(docker ps -aq -f name="^${container}$")" ] || continue
  mkdir -p "coverage-output/server-${container}"
  docker cp "${container}:/wheel-coverage/server/." "coverage-output/server-${container}/" || true
done
${COMPOSE} stop wheel_release_test wheel_auth >/dev/null 2>&1 || true
node coverage-tools/report.js coverage-output
