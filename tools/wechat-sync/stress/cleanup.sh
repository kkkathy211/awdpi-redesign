#!/usr/bin/env bash
# Deletes the stress test's branches (stress-*, including stress-state) and the local records. Usage: cleanup.sh
set -euo pipefail
root=$(git rev-parse --show-toplevel)
for b in $(git -C "$root" ls-remote --heads origin 'refs/heads/stress-*' | sed 's|.*refs/heads/||'); do
  git -C "$root" push -q origin --delete "$b" && echo "Deleted $b"
done
dir=${STRESS_DIR:-${TMPDIR:-/tmp}/awdpi-stress}
[[ -d "$dir" ]] && rm -rf -- "$dir" && echo "Removed $dir"
