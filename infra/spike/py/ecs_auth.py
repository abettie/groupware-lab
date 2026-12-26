"""S3 の認可を有効にしたとき、task の AWS CLI が S3 を使えるか。引数は認証情報の渡し方。"""

import json
import os
import sys

from common import RUN, check, client, info, item
from ecs_common import run_once, setup

LABEL = sys.argv[1]
s3, iam = client("s3"), client("iam")

SCRIPT = r"""
echo "CRED keyid=$(echo "${AWS_ACCESS_KEY_ID:-none}" | cut -c1-4) secret=${AWS_SECRET_ACCESS_KEY:+set} token=${AWS_SESSION_TOKEN:+set} uri=${AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:+set} endpoint=$AWS_ENDPOINT_URL"
echo "WHO $(aws sts get-caller-identity --query Arn --output text 2>&1 | tr '\n' ' ')"
echo hello > /tmp/in
run() { name=$1; shift; if out=$("$@" 2>&1); then echo "$name OK"; else echo "$name NG $(echo "$out" | tr '\n' ' ')"; fi; }
run PUT aws s3api put-object --bucket "$BUCKET" --key k --body /tmp/in
run GET aws s3api get-object --bucket "$BUCKET" --key k /tmp/out
run WRONG env AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=wrong AWS_SESSION_TOKEN= aws s3api get-object --bucket "$BUCKET" --key k /tmp/w
run UNSIGNED aws s3api get-object --no-sign-request --bucket "$BUCKET" --key k /tmp/u
"""

with item(f"[{LABEL}] taskからS3"):
    bucket = f"spike-auth-{LABEL}-{RUN}"
    s3.create_bucket(Bucket=bucket, CreateBucketConfiguration={"LocationConstraint": "ap-northeast-1"})
    role = iam.create_role(RoleName=f"auth-{LABEL}-{RUN}", AssumeRolePolicyDocument=json.dumps({"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Service": "ecs-tasks.amazonaws.com"}, "Action": "sts:AssumeRole"}]}))["Role"]["Arn"]
    env = [("BUCKET", bucket)]
    if LABEL == "env-test":
        env += [("AWS_ACCESS_KEY_ID", "test"), ("AWS_SECRET_ACCESS_KEY", "test")]
    _, out = run_once(setup(f"auth-{LABEL}"), "cli", os.environ["AWSCLI_IMAGE"], SCRIPT, env, taskRoleArn=role)
    lines = {line.split()[0]: line for line in out if line}
    info(f"[{LABEL}] taskの認証情報", lines.get("CRED"))
    info(f"[{LABEL}] get-caller-identity", lines.get("WHO"))
    for name in ("PUT", "GET"):
        check(f"[{LABEL}] taskから{name}", lines.get(name) == f"{name} OK", lines.get(name))
    check(f"[{LABEL}] 誤ったsecretは拒否", "SignatureDoesNotMatch" in lines.get("WRONG", ""), lines.get("WRONG"))
    check(f"[{LABEL}] 署名なしは拒否", "AccessDenied" in lines.get("UNSIGNED", ""), lines.get("UNSIGNED"))
