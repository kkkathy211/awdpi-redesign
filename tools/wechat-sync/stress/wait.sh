#!/usr/bin/env bash
# Waits until no import run on the test branch is queued or running, then lists the runs. Usage: wait.sh <branch>
set -euo pipefail
branch=${1:?}
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)
runs() { gh run list -R "$repo" -w wechat-import.yml -b "$branch" -L 200 --json databaseId,status,conclusion,createdAt "$@"; }
sleep 15
while [[ $(runs -q '[.[] | select(.status != "completed")] | length') != 0 ]]; do sleep 20; done
runs -q '.[] | "\(.databaseId)  \(.createdAt)  \(.conclusion)"'
