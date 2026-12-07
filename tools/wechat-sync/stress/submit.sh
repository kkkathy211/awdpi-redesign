#!/usr/bin/env bash
# Plays the internal form in the stress test (see README.md): submits test articles to the import workflow on a test
# branch in the form's order: inbox/<id>.json, start the workflow, then status/<id>.json "queued".
# Usage: submit.sh <branch> <round> <count> [gap seconds] [--edit]
#   gap 0 (default) sends all at once, like the Chrome extension sending a burst; more spaces them out.
#   --edit sends the articles of an earlier <round> again with a changed text (a corrected article sent again).
# Records each submission in $STRESS_DIR/<branch>/submissions.tsv: id, slug, WeChat id, edited (0/1).
set -euo pipefail
branch=${1:?} round=${2:?} count=${3:?} gap=${4:-0} edit=0
[[ "${5:-}" == --edit ]] && edit=1
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)
dir=${STRESS_DIR:-${TMPDIR:-/tmp}/awdpi-stress}/$branch
state=$dir/state
mkdir -p "$dir"
[[ -d "$state/.git" ]] || git clone -q --branch stress-state "https://github.com/$repo.git" "$state"
mkdir -p "$state/$branch/inbox" "$state/$branch/status"

save() { # commit and push the state branch, retrying while runs write to it too
  git -C "$state" add -A
  git -C "$state" diff --cached --quiet && return 0
  git -C "$state" commit -q -m "$1"
  for _ in $(seq 1 20); do
    git -C "$state" pull -q --rebase origin stress-state && git -C "$state" push -q origin HEAD:stress-state && return 0
    sleep $((RANDOM % 3 + 1))
  done
  echo "Could not push the state branch" >&2
  return 1
}

now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
ids=()
for i in $(seq 1 "$count"); do
  id=$(uuidgen | tr 'A-Z' 'a-z')
  title="压力测试 $round 第 $i 篇"
  slug=20261207-$(printf '%s' "$title" | shasum -a 256 | cut -c1-4)
  mid=$(printf '%s' "$branch-$round-$i" | cksum | cut -d' ' -f1)
  extra=""
  [[ $edit == 1 ]] && extra="<p>修改版，$now 重新提交。</p>"
  jq -n --arg id "$id" --arg slug "$slug" --arg title "$title" --arg mid "$mid" --arg now "$now" \
    --arg html "<p>这是导入工作流压力测试的文章，只在测试分支上。</p><p>第 $i 篇。</p>$extra" \
    --arg url "https://kkkathy211.github.io/awdpi-redesign/zh-cn/stories/$slug/" \
    '{id: $id, slug: $slug, date: "2026-12-07", url: $url, origin: "original", authorised: false, category: "org",
      description: "压力测试", submittedAt: $now, via: "extension",
      article: {title: $title, html: $html, biz: "Mzg3MjY5ODAyNA==", mid: $mid, idx: "1",
                link: ("https://mp.weixin.qq.com/s/stress" + $mid)}}' > "$state/$branch/inbox/$id.json"
  jq -n --arg t "$title" --arg url "https://kkkathy211.github.io/awdpi-redesign/zh-cn/stories/$slug/" --arg now "$now" \
    '{state: "queued", title: $t, url: $url, at: $now}' > "$dir/$id.status"
  printf '%s\t%s\t%s\t%s\n' "$id" "$slug" "Mzg3MjY5ODAyNA==-$mid-1" "$edit" >> "$dir/submissions.tsv"
  ids+=("$id")
done

start() { gh workflow run wechat-import.yml -R "$repo" --ref "$branch" -f id="$1" >/dev/null; }
queued() { mv "$dir/$1.status" "$state/$branch/status/$1.json"; }

if [[ "$gap" == 0 ]]; then
  save "$round: inbox"
  for id in "${ids[@]}"; do start "$id" & done
  wait
  for id in "${ids[@]}"; do queued "$id"; done
  save "$round: queued"
else
  for id in "${ids[@]}"; do
    save "$round: inbox"
    start "$id"
    queued "$id"
    save "$round: queued $id"
    sleep "$gap"
  done
fi
echo "Submitted ${#ids[@]} articles (round $round) to $branch at $now"
