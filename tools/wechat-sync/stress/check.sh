#!/usr/bin/env bash
# Checks a test branch after its import runs have finished (wait.sh). Usage: check.sh <branch>
# Passes only if:
#   - no import run failed (cancelled runs are expected: GitHub keeps one waiting run and cancels the others);
#   - every submission's progress page says "published";
#   - every test article is on the branch exactly once, in Chinese and in English, with its latest text;
#   - each English version was written once per change of the article, not again by every run that saw it;
#   - no file has conflict markers.
set -uo pipefail
branch=${1:?}
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)
dir=${STRESS_DIR:-${TMPDIR:-/tmp}/awdpi-stress}/$branch
git -C "$dir/state" pull -q --rebase origin stress-state
git fetch -q origin "$branch"
ref=FETCH_HEAD
bad=0
fail() { echo "FAIL  $*"; bad=$((bad + 1)); }

echo "== Runs"
gh run list -R "$repo" -w wechat-import.yml -b "$branch" -L 200 --json conclusion \
  -q 'group_by(.conclusion)[] | "\(.[0].conclusion): \(length)"'
failed=$(gh run list -R "$repo" -w wechat-import.yml -b "$branch" -L 200 --json conclusion,databaseId \
  -q '[.[] | select(.conclusion == "failure") | .databaseId] | join(" ")')
[[ -z "$failed" ]] || fail "failed runs: $failed"

echo "== Submissions"
n=0
while IFS=$'\t' read -r id slug wid edited; do
  n=$((n + 1))
  st=$(jq -r .state "$dir/state/$branch/status/$id.json" 2>/dev/null)
  [[ "$st" == published ]] || fail "$id ($slug): progress page says ${st:-nothing}"
done < "$dir/submissions.tsv"
echo "$n submissions"

echo "== Articles"
cut -f3 "$dir/submissions.tsv" | sort -u | while read -r wid; do
  before=$bad
  slug=$(awk -F'\t' -v w="$wid" '$3 == w {print $2; exit}' "$dir/submissions.tsv")
  edits=$(awk -F'\t' -v w="$wid" '$3 == w && $4 == 1' "$dir/submissions.tsv" | wc -l | tr -d ' ')
  last=$(awk -F'\t' -v w="$wid" '$3 == w {e = $4} END {print e}' "$dir/submissions.tsv")
  files=$(git grep -l "wechat_id: \"$wid\"" "$ref" -- content/stories | wc -l | tr -d ' ')
  [[ "$files" == 1 ]] || { fail "$slug: in $files Chinese files"; continue; }
  zh=$(git show "$ref:content/stories/$slug.html" 2>/dev/null) || { fail "$slug: Chinese file missing"; continue; }
  en=$(git show "$ref:content/stories-en/$slug.html" 2>/dev/null) || { fail "$slug: English version missing"; continue; }
  if [[ "$last" == 1 ]]; then
    grep -q 修改版 <<<"$zh" || fail "$slug: Chinese text is not the corrected one"
    grep -q 修改版 <<<"$en" || fail "$slug: English version is not of the corrected text"
  fi
  writes=$(git log --format=%h "$ref" -- "content/stories-en/$slug.html" | wc -l | tr -d ' ')
  want=$((1 + edits))
  [[ "$writes" == "$want" ]] || fail "$slug: English version written $writes times, expected $want"
  ((bad == before)) && echo "ok    $slug  (edited: $edits, English written $writes times)"
done | tee "$dir/articles.txt"
bad=$((bad + $(grep -c '^FAIL' "$dir/articles.txt")))

echo "== Conflict markers"
if git grep -l -E '^(<<<<<<<|>>>>>>>) ' "$ref" -- content static >/dev/null; then fail "conflict markers in the content"; else echo "none"; fi

echo
if ((bad)); then echo "RESULT: $bad problem(s)"; exit 1; else echo "RESULT: all checks passed"; fi
