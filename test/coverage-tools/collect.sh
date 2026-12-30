#!/bin/bash
#write the report of the coverage of the client which T3 and T4 collected (coverage-tools/README.md)
#run in test/ after the tests: bash coverage-tools/collect.sh
#the coverage is already in coverage-output/client (written by playwright/fixtures.js and playwright-ct/fixtures.js)
cd "$(dirname "$0")/.." || exit 1
node coverage-tools/report.js coverage-output
