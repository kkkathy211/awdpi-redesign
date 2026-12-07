"""Turns the import workflow into its stress-test version (see README.md). Usage: patch-workflow.py <workflow file>

- The AWS sign-in step becomes a step that puts fake-aws first on the PATH (the AWS role only trusts main).
- GH_TOKEN and STRESS_NS are set for fake-aws.
- An older workflow (used to show that the test catches the 2026-12-07 failure) is made to stay on its branch:
  its own queue, pull and push on the branch, no publishing. A current workflow already does all three.
Nothing else changes, so the test runs the workflow's real steps.
"""
import sys

path = sys.argv[1]
s = open(path, encoding="utf-8").read()

aws_step = """      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ env.AWS_ROLE }}
          aws-region: ${{ env.AWS_REGION }}
"""
fake_step = """      - name: Stress test - use fake-aws instead of AWS
        run: |
          mkdir -p "$RUNNER_TEMP/fakebin"
          install -m 755 tools/wechat-sync/stress/fake-aws "$RUNNER_TEMP/fakebin/aws"
          echo "$RUNNER_TEMP/fakebin" >> "$GITHUB_PATH"
"""
assert s.count(aws_step) == 1, "AWS step not found"
s = s.replace(aws_step, fake_step)

env_head = "env:\n  AWS_REGION:"
assert s.count(env_head) == 1, "env block not found"
s = s.replace(env_head, "env:\n  GH_TOKEN: ${{ github.token }}\n  STRESS_NS: ${{ github.ref_name }}\n  AWS_REGION:")

legacy = [
    ("  group: wechat-import\n", "  group: wechat-import-${{ github.ref_name }}\n"),
    ("git pull -q --rebase origin main && git push -q origin HEAD:main",
     'git pull -q --rebase origin "$GITHUB_REF_NAME" && git push -q origin "HEAD:$GITHUB_REF_NAME"'),
    ("        if: env.DRY_RUN != 'true' && steps.commit.outputs.changed == 'true'\n",
     "        if: env.DRY_RUN != 'true' && steps.commit.outputs.changed == 'true' && github.ref_name == 'main'\n"),
]
for old, new in legacy:
    s = s.replace(old, new)
for must in ["group: wechat-import-${{ github.ref_name }}", 'push -q origin "HEAD:$GITHUB_REF_NAME"',
             "github.ref_name == 'main'"]:
    assert must in s, f"could not keep the run on its branch: {must}"

open(path, "w", encoding="utf-8").write(s)
