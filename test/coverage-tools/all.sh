#!/bin/bash
#code coverage of the client tests (T2, Vitest), and of the client in the component tests in a browser (T3) and
#the E2E tests (T4, Playwright), in two reports
#(coverage-tools/README.md)
#run in test/: npm run test:coverage [-- <options for playwright test, e.g. s1BasicWorkflow.spec.js>]
cd "$(dirname "$0")/.." || exit 1
COMPOSE="docker compose -f compose.yml -f compose.coverage.yml"
rm -fr coverage-output

bash coverage-tools/client.sh
status=$?

${COMPOSE} up -d --build wheel_release_test wheel_release_test_server wheel_auth || exit 1
npx wait-on http://localhost:8089 http://localhost:8090/login --timeout 600000 || exit 1
bash register-test-key.sh || exit 1
WHEEL_COVERAGE=1 npx playwright test "$@" || status=$?
#T3, compiled as in the build for T4 (playwright-ct/vite.config.js); Vue reports no warnings in this run
NODE_ENV=production WHEEL_COVERAGE=1 npx playwright test -c playwright-ct.config.js || status=$?
bash coverage-tools/collect.sh
${COMPOSE} down
exit ${status}
