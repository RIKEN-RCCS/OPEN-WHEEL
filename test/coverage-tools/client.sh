#!/bin/bash
#code coverage of the client tests (T2, Vitest) into coverage-output/client-ut (coverage-tools/README.md)
#run in test/: bash coverage-tools/client.sh [<options for vitest run>]
#It is kept apart from the report of the E2E tests: the instrumentation of Vitest differs from that of the
#client built for the E2E tests, so that the two can not be merged file by file.
cd "$(dirname "$0")/../../client" || exit 1
npx vitest run --coverage.enabled --coverage.provider=istanbul \
  --coverage.reporter=json-summary --coverage.reporter=html --coverage.reporter=text-summary \
  --coverage.reportsDirectory=../test/coverage-output/client-ut "$@"
