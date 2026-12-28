---
name: e2e-test
description: how to run E2E test
---
The E2E tests (T4) use Playwright against a real WHEEL server in docker (`test/playwright/`). There
is no mock server.

Before you run E2E test, make sure all docker containers for the test are down.

```bash
npm run -w test test:pw:stop
```

Run all E2E tests (starts the containers, runs, and stops them):

```bash
npm run -w test test:pw
```

To run separate spec files, prepare the containers first, and shut them down after all tests are
done. You can keep the containers if you will run tests again soon.

```bash
npm run -w test test:pw:start   # wheel, wheel_release_test_server and wheel_auth
cd test && npx playwright test s1BasicWorkflow.spec.js   # --headed to watch the screen
npm run -w test test:pw:stop
```

- The first time, install the browser: `cd test && npx playwright install chromium`.
- On failure, screenshots and traces are in `test/playwright-results/`
  (`npx playwright show-trace <trace.zip>`).
- The tests use `test/wheel_config/` as the WHEEL config of the container. Check `git status` after
  the run; a stopped run can leave remote hosts it registered.
- Tests that need real environments (`test/playwright/remote/`) and the one-shot project runner
  (`test/playwright/oneshot/`) are saved with skip. See the head of each file.
- Client component tests (T2) run with `npm run test -w client`.
- Client component tests in a real browser (T3) run with `cd test && npm run test:ct` (no server).
- The E2E tests and the server unit tests use the same container name (`wheel_release_test_server`);
  do not run them at the same time.
