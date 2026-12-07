#!/usr/bin/env bash
# Imports each submission listed in $RUNNER_TEMP/ids (from pending.sh) and commits each article on its own, so one
# that fails leaves nothing behind and does not stop the others. A failed one gets "failed" on its progress page.
# Writes the imported ids to $RUNNER_TEMP/done, those that added or changed something on the site to
# $RUNNER_TEMP/changed (only these are translated again), and each result to $RUNNER_TEMP/<id>/result.json.
# Fails only when nothing was imported. Used by .github/workflows/wechat-import.yml.
set -uo pipefail
UUID='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
: > "$RUNNER_TEMP/done"
: > "$RUNNER_TEMP/changed"
# The ids come in on descriptor 3, so nothing in the loop can swallow them by reading stdin.
while read -r id <&3; do
  [[ "$id" =~ $UUID ]] || continue
  export ID="$id"
  dir="$RUNNER_TEMP/$id"
  mkdir -p "$dir"
  echo "::group::Import $id"
  tools/wechat-sync/status.sh running || true
  if aws s3 cp "s3://$BUCKET/inbox/$id.json" "$dir/submission.json" --only-show-errors &&
    node tools/wechat-sync/import.mjs "$dir/submission.json" . "$dir/result.json"; then
    git add -A content static
    if git diff --cached --quiet; then
      echo "Nothing changed: the article is already on the site as it is."
    else
      git diff --cached --stat | tail -3
      git commit -q -m "Story from WeChat: $(jq -r .title "$dir/result.json")" -m "Submission $id"
      echo "$id" >> "$RUNNER_TEMP/changed"
    fi
    echo "$id" >> "$RUNNER_TEMP/done"
  else
    git reset -q --hard HEAD
    git clean -qfd content static
    message=$(jq -r '.message // empty' "$dir/result.json" 2>/dev/null || true)
    tools/wechat-sync/status.sh failed "$(jq -nc --arg m "${message:-导入时出错}" '{message: $m}')" || true
    echo "::warning::Submission $id was not imported: ${message:-error}"
  fi
  echo "::endgroup::"
done 3< "$RUNNER_TEMP/ids"
[[ -s "$RUNNER_TEMP/done" ]]
