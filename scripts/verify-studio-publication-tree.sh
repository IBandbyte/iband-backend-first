#!/usr/bin/env bash
set -euo pipefail

expected_head="${1:?exact publication commit required}"
certified=4431b827c12fef97ec787ba6143aadbe8a1b62aa
followup=20feceebee4a4c3ae31999a0f795186cd9cb3806
application_tree=1ea8d0b2e8955b4eb0359ccfe62524ac8e7c1a3b
test "$(git rev-parse HEAD)" = "$expected_head"
test "$(git rev-parse HEAD^)" = "$followup"
test "$(git rev-parse HEAD~3)" = "$certified"

# Remove only reviewed CI and browser-verifier changes in a temporary
# index. All application files must equal the verified follow-up tree.
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export GIT_INDEX_FILE="$scratch/index"
git read-tree HEAD
git restore --source "$followup" --staged -- \
  .github/workflows/isolated-studio-backend-authority-adoption.yml \
  .github/workflows/verify-studio-genuine-clerk-development.yml \
  scripts/studio-acceptance-frontend.patch \
  scripts/verify-studio-creative-assets-browser.mjs \
  scripts/verify-studio-publication-tree.sh
actual_tree="$(git write-tree)"
test "$actual_tree" = "$application_tree"
printf 'GREEN STUDIO_PUBLICATION_MATCHES_EXACT_APPLICATION_TREE %s\n' "$actual_tree"
