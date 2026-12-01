#!/usr/bin/env bash
# Prints the submissions one run of .github/workflows/wechat-import.yml imports, one id per line: the one the run was
# started for, then every other submission from the last 3 days that is still waiting (status "queued" or "waiting",
# not a dry run). GitHub keeps only one pending run of the workflow and cancels the others, so when the Chrome
# extension submits several articles at once, the run that does start picks up the ones whose runs were cancelled.
# A dry run imports only its own submission.
set -euo pipefail
echo "$ID"
[[ "${DRY_RUN:-false}" == "true" ]] && exit 0
since=$(date -u -d '3 days ago' +%Y-%m-%dT%H:%M:%SZ)
keys=$(aws s3api list-objects-v2 --bucket "$BUCKET" --prefix status/ \
  --query "Contents[?LastModified>='$since'].Key" --output text)
for key in $keys; do
  [[ "$key" =~ ^status/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$ ]] || continue
  id=${BASH_REMATCH[1]}
  [[ "$id" == "$ID" ]] && continue
  if aws s3 cp "s3://$BUCKET/$key" - 2>/dev/null |
    jq -e '(.state == "queued" or .state == "waiting") and (.dryRun != true)' >/dev/null; then
    echo "$id"
  fi
done
