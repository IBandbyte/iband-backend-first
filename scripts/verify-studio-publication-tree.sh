#!/usr/bin/env bash
set -euo pipefail

expected_head="${1:?exact publication commit required}"
certified=4431b827c12fef97ec787ba6143aadbe8a1b62aa
previous_application=643b532d8acd50b3c17ff43327edf465a879d68b
application_tree=6e54607876205e8d688526ad072acdef3ed976e0
test "$(git rev-parse HEAD)" = "$expected_head"
test "$(git rev-parse HEAD^)" = "$certified"
test "$(git rev-parse HEAD~2)" = "$previous_application"

# Reproduce the application tree outside the working index. Every path not
# named here must match the locally qualified application, including the
# runtime, original physical verifiers and the fixture-browser checks.
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export GIT_INDEX_FILE="$scratch/index"
git read-tree HEAD
git restore --source "$previous_application" --staged -- \
  .github/workflows/isolated-studio-backend-authority-adoption.yml \
  .github/workflows/verify-studio-genuine-clerk-development.yml \
  scripts/studio-acceptance-frontend.patch \
  scripts/verify-studio-genuine-clerk-application.mjs
git update-index --force-remove -- \
  scripts/verify-studio-publication-tree.sh \
  scripts/verify-creative-asset-snapshot-topology.mjs
actual_tree="$(git write-tree)"
test "$actual_tree" = "$application_tree"
printf 'GREEN STUDIO_PUBLICATION_MATCHES_EXACT_APPLICATION_TREE %s\n' "$actual_tree"
