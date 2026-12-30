#!/bin/bash
# keep the coverage which the CI (ci.yml) measured for a merged pull request in the branch coverage-data,
# as the base of the next pull requests (.github/scripts/coverageGate.mjs). The last commits which have none are
# handled, so that a missed one is caught up later. Only the result of a pull request whose content is exactly
# that of the merge commit is kept.
set -euo pipefail
# artifact name of ci.yml : directory in coverage-data
targets="coverage-server-ut:server-ut coverage-client-ut:client-ut coverage-client-browser:client-browser"
data="$(mktemp -d)/data"
if git ls-remote --exit-code origin refs/heads/coverage-data >/dev/null; then
  git fetch --quiet origin coverage-data
  git worktree add --quiet --detach "$data" FETCH_HEAD
else
  git worktree add --quiet --detach "$data"
  git -C "$data" switch --quiet --orphan coverage-data
fi
for sha in $(git log --first-parent --format=%H -n 10); do
  head=$(gh api "repos/$GITHUB_REPOSITORY/commits/$sha/pulls" -q "[.[] | select(.merged_at != null and .merge_commit_sha == \"$sha\")][0].head.sha // empty")
  [ -n "$head" ] || continue
  # only a result for exactly this content counts
  [ "$(gh api "repos/$GITHUB_REPOSITORY/git/commits/$head" -q .tree.sha 2>/dev/null || true)" = "$(git rev-parse "$sha^{tree}")" ] || continue
  run=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$head&event=pull_request" -q '[.workflow_runs[] | select(.conclusion == "success")][0].id // empty')
  [ -n "$run" ] || continue
  for target in $targets; do
    name=${target%%:*}
    dir=${target#*:}
    file="$data/$dir/$sha.json"
    [ -e "$file" ] && continue
    tmp=$(mktemp -d)
    gh run download "$run" -n "$name" -D "$tmp" || continue
    mkdir -p "$data/$dir"
    jq '{total}' "$tmp/coverage-summary.json" >"$file"
    echo "stored the coverage of $dir for $sha"
  done
done
git -C "$data" add -A
if git -C "$data" diff --cached --quiet; then
  echo "nothing to store"
  exit 0
fi
git -C "$data" -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "coverage of $(git rev-parse --short HEAD)"
git -C "$data" push --quiet origin HEAD:refs/heads/coverage-data
