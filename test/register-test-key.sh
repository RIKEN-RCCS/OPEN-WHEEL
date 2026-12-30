#!/usr/bin/env bash
#
# Copyright (c) Center for Computational Science, RIKEN All rights reserved.
# See License in the project root for the license information.
#
# WHEEL logs in with an SSH key only. Give the test containers one: a throwaway key that exists
# only in the ssh-agent of the WHEEL container (started by entrypoint.sh) and whose public part
# is accepted by the test server. Run again after the containers are recreated.
#   bash register-test-key.sh [WHEEL container] [test server container]
set -euo pipefail
wheel=${1:-wheel}
server=${2:-wheel_release_test_server}
agent=/tmp/wheel-ssh-agent.sock
for i in {1..60}; do
  if docker exec "$wheel" test -S "$agent"; then break; fi
  if [ "$i" = 60 ]; then echo "no ssh-agent in container $wheel" >&2; exit 1; fi
  sleep 1
done
public=$(docker exec -e SSH_AUTH_SOCK="$agent" "$wheel" sh -c '
  set -e
  dir=$(mktemp -d); trap "rm -rf $dir" EXIT
  ssh-keygen -q -t ed25519 -N "" -C wheel-e2e-test -f "$dir/key"
  ssh-add -q "$dir/key"
  cat "$dir/key.pub"')
printf '%s\n' "$public" | docker exec -i "$server" sh -c '
  set -e
  dir=/home/testuser/.ssh
  mkdir -p "$dir"
  cat >> "$dir/authorized_keys"
  chown -R testuser "$dir"
  chmod 700 "$dir"
  chmod 600 "$dir/authorized_keys"'
echo "test key registered: $wheel -> $server"
