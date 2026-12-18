#!/usr/bin/env bash
set -euo pipefail

expected_head="${1:?exact publication commit required}"
certified=c0dab637666a8bd88c93ee6603cccd02e750d595
application=01f2236f354a8cda7666e21e25861c35ee6fcdbf
application_tree=e478eccd297fbf4779e0762c884e00771cf9fa2a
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
  scripts/verify-studio-editor-clerk-witness.mjs \
  scripts/verify-studio-publication-transport.mjs \
  scripts/verify-studio-publication-tree.sh
actual_tree="$(git write-tree)"
test "$actual_tree" = "$application_tree"
printf 'GREEN STUDIO_PUBLICATION_MATCHES_EXACT_APPLICATION_TREE %s\n' "$actual_tree"
