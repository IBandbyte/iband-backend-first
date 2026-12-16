#!/usr/bin/env bash
set -euo pipefail

expected_head="${1:?exact publication commit required}"
certified=5e6dbcbd67ab445dcc2b77c2c12557429be66740
application=93985f3e64091a97b4c725ff8106ad9d892b3d29
application_tree=cce8873bad4636c0a5a82603311a2b6c61476f4d
test "$(git rev-parse HEAD)" = "$expected_head"
git diff --quiet --no-ext-diff "$expected_head" --
test "$(git rev-parse HEAD^)" = "$application"
test "$(git rev-parse "$application^{tree}")" = "$application_tree"

# The checkout includes the certified protected ancestor in its history.
git merge-base --is-ancestor "$certified" "$application"

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export GIT_INDEX_FILE="$scratch/index"
git read-tree "$expected_head"
git restore --source "$application" --staged -- \
  .github/workflows/isolated-studio-backend-authority-adoption.yml \
  .github/workflows/verify-studio-genuine-clerk-development.yml \
  scripts/studio-acceptance-frontend.commit \
  scripts/studio-acceptance-frontend.patch \
  scripts/verify-studio-genuine-clerk-application.mjs \
  scripts/verify-studio-physical-browser.mjs \
  scripts/verify-studio-production-budget-clerk-witness.mjs \
  scripts/verify-studio-publication-transport.mjs \
  scripts/verify-studio-publication-tree.sh
actual_tree="$(git write-tree)"
test "$actual_tree" = "$application_tree"
printf 'GREEN STUDIO_PUBLICATION_MATCHES_EXACT_APPLICATION_TREE %s\n' "$actual_tree"
