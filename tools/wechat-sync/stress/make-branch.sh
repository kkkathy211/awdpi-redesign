#!/usr/bin/env bash
# Makes and pushes a test branch for the stress test (see README.md): the website as on origin/main, with the import
# workflow and scripts from this working copy, and AWS and the translation model swapped for the stand-ins here.
# Usage: make-branch.sh <stress-name> [--base <commit>]
#   --base takes the website and the import workflow from that commit instead (to test an older version).
set -euo pipefail
branch=${1:?Usage: make-branch.sh <stress-name> [--base <commit>]}
base=""
[[ "${2:-}" == --base ]] && base=${3:?}
[[ "$branch" == stress-* && "$branch" != stress-state ]] || { echo "The branch name must be stress-<name>." >&2; exit 1; }
root=$(git rev-parse --show-toplevel)
here=$root/tools/wechat-sync/stress
work=$(mktemp -d)/branch
git -C "$root" fetch -q origin main
git -C "$root" worktree add -q --detach "$work" "${base:-origin/main}"
trap 'git -C "$root" worktree remove --force "$work"' EXIT

if [[ -z "$base" ]]; then
  for f in .github/workflows/wechat-import.yml tools/wechat-sync/import-queue.sh tools/wechat-sync/pending.sh \
    tools/wechat-sync/status.sh; do
    cp "$root/$f" "$work/$f"
  done
fi
mkdir -p "$work/tools/wechat-sync/stress"
cp "$here/fake-aws" "$here/fake-translate.mjs" "$here/patch-workflow.py" "$work/tools/wechat-sync/stress/"
cp "$here/fake-translate.mjs" "$work/tools/wechat-sync/translate.mjs"
python3 "$here/patch-workflow.py" "$work/.github/workflows/wechat-import.yml"
git -C "$work" add -A
git -C "$work" commit -q -m "Stress test: stand-ins for AWS and the translation model"
git -C "$work" push -q -f origin "HEAD:refs/heads/$branch"
echo "Pushed $branch ($(git -C "$work" rev-parse --short HEAD), from ${base:-origin/main})"

# The branch that holds the stand-in S3 objects, created empty the first time.
if ! git -C "$root" ls-remote --exit-code -q origin refs/heads/stress-state >/dev/null; then
  empty=$(git -C "$root" mktree </dev/null)
  commit=$(git -C "$root" commit-tree "$empty" -m "Stress test state (stand-in for S3)")
  git -C "$root" push -q origin "$commit:refs/heads/stress-state"
  echo "Created stress-state"
fi
