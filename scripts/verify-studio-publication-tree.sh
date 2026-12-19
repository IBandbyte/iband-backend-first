#!/usr/bin/env bash
set -euo pipefail

expected_head="${1:?exact publication commit required}"
published=c90657f5b95948fc7aadc490781981f6073b671c
published_application=01f2236f354a8cda7666e21e25861c35ee6fcdbf
application=c7f3ebb3401ed9ac1d9d25997c1b935394e76ecb
application_tree=8c6c5f2a9553833795c5e7a374d754bc4ee159e9
test "$(git rev-parse HEAD)" = "$expected_head"
git diff --quiet --no-ext-diff "$expected_head" --
test "$(git rev-parse HEAD^)" = "$published"
test "$(git rev-parse "$published^")" = "$published_application"
test "$(git hash-object -t commit --stdin < scripts/studio-acceptance-backend.commit)" = "$application"
test "$(sed -n '1s/^tree //p' scripts/studio-acceptance-backend.commit)" = "$application_tree"

# Restore only the acceptance-overlay paths to their app versions in a temporary index.
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export GIT_INDEX_FILE="$scratch/index"
git read-tree "$expected_head"
git restore --source "$published_application" --staged -- \
  .github/workflows/isolated-studio-backend-authority-adoption.yml \
  .github/workflows/verify-studio-genuine-clerk-development.yml \
  scripts/studio-acceptance-backend.commit \
  scripts/studio-acceptance-frontend.commit \
  scripts/studio-acceptance-frontend.patch \
  scripts/studio-first-film-fixture.py \
  scripts/verify-studio-editor-clerk-witness.mjs \
  scripts/verify-studio-first-film-clerk-witness.mjs \
  scripts/verify-studio-genuine-clerk-application.mjs \
  scripts/verify-studio-publication-transport.mjs \
  scripts/verify-studio-publication-tree.sh
actual_tree="$(git write-tree)"
test "$actual_tree" = "$application_tree"
printf 'GREEN STUDIO_PUBLICATION_MATCHES_EXACT_APPLICATION_TREE %s\n' "$actual_tree"
