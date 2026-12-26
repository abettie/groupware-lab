"""ECS(Fargate)と ELB v2 の検証。"""

import datetime
import json
import os
import ssl
import subprocess
import time

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from common import RUN, check, client, http, info, item, wait_until

ecs, elb, ec2 = client("ecs"), client("elbv2"), client("ec2")
logs, sm, ssm, iam = client("logs"), client("secretsmanager"), client("ssm"), client("iam")
s3, sqs, rds, acm = client("s3"), client("sqs"), client("rds"), client("acm")
NGINX = os.environ["NGINX_IMAGE"]
PG_IMAGE = os.environ["PG_IMAGE"]
DB_PW = os.environ["DB_PW"]
SECRET = os.environ["APP_SECRET"]
HTTP_PORT, HTTPS_PORT = 8080, 8443
CLUSTER = f"spike-{RUN}"
LOG_GROUP = f"/spike/ecs-{RUN}"
BUCKET = f"spike-ecs-{RUN}"

vpc = ec2.describe_vpcs(Filters=[{"Name": "is-default", "Values": ["true"]}])["Vpcs"][0]["VpcId"]
subnets = [s["SubnetId"] for s in ec2.describe_subnets(Filters=[{"Name": "vpc-id", "Values": [vpc]}])["Subnets"]][:2]
sg = ec2.create_security_group(GroupName=CLUSTER, Description="spike", VpcId=vpc)["GroupId"]
netconf = {"awsvpcConfiguration": {"subnets": subnets, "securityGroups": [sg], "assignPublicIp": "DISABLED"}}

s3.create_bucket(Bucket=BUCKET, CreateBucketConfiguration={"LocationConstraint": "ap-northeast-1"})
queue_url = sqs.create_queue(QueueName=CLUSTER)["QueueUrl"]
logs.create_log_group(logGroupName=LOG_GROUP)
secret_arn = sm.create_secret(Name=f"{CLUSTER}/app", SecretString=SECRET)["ARN"]
ssm.put_parameter(Name=f"/{CLUSTER}/param", Value=SECRET + "-ssm", Type="SecureString")
ssm_arn = ssm.get_parameter(Name=f"/{CLUSTER}/param")["Parameter"]["ARN"]
role = iam.create_role(RoleName=CLUSTER, AssumeRolePolicyDocument=json.dumps({"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Service": "ecs-tasks.amazonaws.com"}, "Action": "sts:AssumeRole"}]}))["Role"]["Arn"]
ecs.create_cluster(clusterName=CLUSTER)

SCRIPT = r"""
mkdir -p /usr/share/nginx/html/b
for d in . b; do echo "svc=$SVC ver=$APP_VER host=$(hostname) plain=$PLAIN secret=$APP_SECRET param=$APP_PARAM" > /usr/share/nginx/html/$d/index.html; done
echo "START svc=$SVC ver=$APP_VER"
echo "AWSENV $(env | grep -E '^(AWS_|ECS_)' | grep -v -E 'KEY|TOKEN' | tr '\n' ' ')"
for h in gwspike-floci floci localhost.floci.io; do
  c=$(curl -s -m 3 -o /dev/null -w '%{http_code}' --aws-sigv4 aws:amz:ap-northeast-1:s3 --user test:test -H 'x-amz-content-sha256: UNSIGNED-PAYLOAD' -X PUT --data-binary ok http://$h:4566/$BUCKET/$SVC-$h)
  echo "PROBE s3 $h $c"
  c=$(curl -s -m 3 -o /dev/null -w '%{http_code}' --aws-sigv4 aws:amz:ap-northeast-1:sqs --user test:test -H 'X-Amz-Target: AmazonSQS.SendMessage' -H 'Content-Type: application/x-amz-json-1.0' -d "{\"QueueUrl\":\"$QUEUE_URL\",\"MessageBody\":\"$h\"}" http://$h:4566/)
  echo "PROBE sqs $h $c"
done
exec nginx -g 'daemon off;'
"""


def taskdef(svc, ver):
    return ecs.register_task_definition(
        family=f"{CLUSTER}-{svc}",
        requiresCompatibilities=["FARGATE"],
        networkMode="awsvpc",
        cpu="256",
        memory="512",
        executionRoleArn=role,
        taskRoleArn=role,
        containerDefinitions=[{
            "name": "web",
            "image": NGINX,
            "essential": True,
            "portMappings": [{"containerPort": 80}],
            "entryPoint": ["sh", "-c"],
            "command": [SCRIPT],
            "environment": [{"name": k, "value": v} for k, v in {"SVC": svc, "APP_VER": ver, "PLAIN": "plain-value", "BUCKET": BUCKET, "QUEUE_URL": queue_url}.items()],
            "secrets": [{"name": "APP_SECRET", "valueFrom": secret_arn}, {"name": "APP_PARAM", "valueFrom": ssm_arn}],
            "logConfiguration": {"logDriver": "awslogs", "options": {"awslogs-group": LOG_GROUP, "awslogs-region": "ap-northeast-1", "awslogs-stream-prefix": svc}},
        }],
    )["taskDefinition"]["taskDefinitionArn"]


lb = elb.create_load_balancer(Name=f"s{RUN}", Subnets=subnets, SecurityGroups=[sg], Scheme="internet-facing", Type="application")["LoadBalancers"][0]
tgs = {}
for svc in ("a", "b"):
    tg = elb.create_target_group(Name=f"{svc}{RUN}", Protocol="HTTP", Port=80, VpcId=vpc, TargetType="ip", HealthCheckPath="/", HealthCheckIntervalSeconds=5, HealthCheckTimeoutSeconds=3, HealthyThresholdCount=2, UnhealthyThresholdCount=2)["TargetGroups"][0]["TargetGroupArn"]
    elb.modify_target_group_attributes(TargetGroupArn=tg, Attributes=[{"Key": "deregistration_delay.timeout_seconds", "Value": "5"}])
    tgs[svc] = tg
listener = elb.create_listener(LoadBalancerArn=lb["LoadBalancerArn"], Protocol="HTTP", Port=HTTP_PORT, DefaultActions=[{"Type": "forward", "TargetGroupArn": tgs["a"]}])["Listeners"][0]["ListenerArn"]
elb.create_rule(ListenerArn=listener, Priority=10, Conditions=[{"Field": "path-pattern", "Values": ["/b/*"]}], Actions=[{"Type": "forward", "TargetGroupArn": tgs["b"]}])
info("ALBのDNS名", lb["DNSName"])


def health(svc):
    return [(t["Target"]["Id"], t["TargetHealth"]["State"]) for t in elb.describe_target_health(TargetGroupArn=tgs[svc])["TargetHealthDescriptions"]]


def all_healthy(svc, n):
    h = health(svc)
    return h if len(h) == n and all(s == "healthy" for _, s in h) else None


def get(path="/"):
    try:
        st, body, _ = http(f"http://127.0.0.1:{HTTP_PORT}{path}", timeout=3)
    except Exception as e:  # noqa: BLE001
        return 0, str(e)
    return st, body.decode(errors="replace").strip()


def running(svc):
    arns = ecs.list_tasks(cluster=CLUSTER, serviceName=svc, desiredStatus="RUNNING")["taskArns"]
    return [t for t in ecs.describe_tasks(cluster=CLUSTER, tasks=arns)["tasks"] if t["lastStatus"] == "RUNNING"] if arns else []


def messages():
    return [e["message"] for e in logs.filter_log_events(logGroupName=LOG_GROUP)["events"]]


with item("service作成"):
    start = time.time()
    for svc in ("a", "b"):
        ecs.create_service(cluster=CLUSTER, serviceName=svc, taskDefinition=taskdef(svc, "1"), desiredCount=1, launchType="FARGATE", networkConfiguration=netconf, loadBalancers=[{"targetGroupArn": tgs[svc], "containerName": "web", "containerPort": 80}])
    wait_until(lambda: all_healthy("a", 1) and all_healthy("b", 1), 120)
    check("Fargateのserviceがip targetでhealthyになる", True, f"{time.time() - start:.1f}s {health('a')} {health('b')}")
    st, body = get("/")
    check("hostからALB経由の応答", st == 200 and "svc=a" in body, st)
    st, body_b = get("/b/")
    check("pathによる振り分け(/b/*)", st == 200 and "svc=b" in body_b, st)
    st, _, _ = http(f"http://127.0.0.1:{HTTP_PORT}/", headers={"Host": lb["DNSName"]})
    check("HostにALBのDNS名を指定", st == 200, st)
    check("環境変数の注入", "plain=plain-value" in body, "plain=plain-value")
    check("secrets(Secrets Manager)の注入", f"secret={SECRET} " in body, "値が一致" if f"secret={SECRET} " in body else "不一致")
    check("secrets(SSM SecureString)の注入", f"param={SECRET}-ssm" in body, "値が一致" if f"param={SECRET}-ssm" in body else "不一致")
    info("taskのnetwork", [a["details"] for a in running("a")[0].get("attachments", [])])

with item("CloudWatch Logs"):
    wait_until(lambda: sum("PROBE sqs localhost.floci.io" in m for m in messages()) >= 2, 40)
    ms = messages()
    streams = [s["logStreamName"] for s in logs.describe_log_streams(logGroupName=LOG_GROUP)["logStreams"]]
    check("awslogsでCloudWatch Logsに出る", any("START svc=a" in m for m in ms), streams)
    info("taskに自動で入る環境変数", next((m for m in ms if m.startswith("AWSENV")), "なし"))
    for m in sorted({m for m in ms if m.startswith("PROBE")}):
        _, svc, host, code = m.split()
        check(f"taskからFlociの{svc}へ({host}:4566)", code == "200", code)
    got = [o["Key"] for o in s3.list_objects_v2(Bucket=BUCKET).get("Contents", [])]
    n = sqs.get_queue_attributes(QueueUrl=queue_url, AttributeNames=["ApproximateNumberOfMessages"])["Attributes"]["ApproximateNumberOfMessages"]
    info("taskが書いたS3 objectとSQS message数", f"{got} sqs={n}")

with item("health check"):
    elb.modify_target_group(TargetGroupArn=tgs["b"], HealthCheckPath="/missing")
    _, sec = wait_until(lambda: any(s == "unhealthy" for _, s in health("b")), 60)
    check("health checkの失敗でunhealthyになる", True, f"{sec}s {health('b')}")
    info("unhealthyのtargetへの応答(AWSはfail open)", get("/b/")[0])
    elb.modify_target_group(TargetGroupArn=tgs["b"], HealthCheckPath="/")
    _, sec = wait_until(lambda: all_healthy("b", len(health("b"))), 90)
    info("healthyに戻るまで", f"{sec}s")
    time.sleep(15)
    info("unhealthy後のservice bのtask", f"running={len(running('b'))} targets={health('b')}")


def watch(cond, timeout=120):
    """cond が真になるまで ALB を叩き続け、(秒, 失敗回数, 総回数) を返す。"""
    start, bad, total = time.time(), 0, 0
    while time.time() - start < timeout:
        st, body = get("/")
        total += 1
        bad += st != 200
        if cond(body if st == 200 else ""):
            return round(time.time() - start, 1), bad, total
        time.sleep(0.5)
    raise TimeoutError(f"{timeout}s 以内に完了しません bad={bad}/{total}")


def host_of(body):
    return next((w[5:] for w in body.split() if w.startswith("host=")), "")


with item("自動復旧"):
    old = running("a")[0]["taskArn"]
    old_host = host_of(get("/")[1])
    ecs.stop_task(cluster=CLUSTER, task=old)
    sec, bad, total = watch(lambda b: b and host_of(b) != old_host)
    wait_until(lambda: all_healthy("a", 1), 90)
    check("taskを止めると自動で作り直される", running("a")[0]["taskArn"] != old, f"新taskの応答まで{sec}s 失敗{bad}/{total}回")

with item("desired count"):
    ecs.update_service(cluster=CLUSTER, service="a", desiredCount=2)
    wait_until(lambda: all_healthy("a", 2), 90)
    hosts = {host_of(get("/")[1]) for _ in range(10)}
    check("desired count 2で2taskに分散", len(hosts) == 2, hosts)
    ecs.update_service(cluster=CLUSTER, service="a", desiredCount=1)
    wait_until(lambda: len(running("a")) == 1 and all_healthy("a", 1), 90)
    check("desired count 1に縮小", True, health("a"))

with item("task definitionの更新"):
    ecs.update_service(cluster=CLUSTER, service="a", taskDefinition=taskdef("a", "2"))
    sec, bad, total = watch(lambda b: "ver=2" in b and len(running("a")) == 1 and all("ver=2" in get("/")[1] for _ in range(4)), 180)
    check("task definitionの更新で入れ替わる", True, f"{sec}s 失敗{bad}/{total}回")

with item("HTTPS listener"):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "app.example.com")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=5)).not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.DNSName("app.example.com")]), False)
            .add_extension(x509.BasicConstraints(ca=True, path_length=0), True).sign(key, hashes.SHA256()))
    pem = cert.public_bytes(serialization.Encoding.PEM)
    carn = acm.import_certificate(Certificate=pem, PrivateKey=key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))["CertificateArn"]
    elb.create_listener(LoadBalancerArn=lb["LoadBalancerArn"], Protocol="HTTPS", Port=HTTPS_PORT, Certificates=[{"CertificateArn": carn}], DefaultActions=[{"Type": "forward", "TargetGroupArn": tgs["a"]}])
    time.sleep(2)
    st, body, _ = http(f"https://localhost:{HTTPS_PORT}/", context=ssl.create_default_context(cadata=pem.decode()))
    check("HTTPS listener(取り込んだ証明書で検証して接続)", st == 200 and b"svc=a" in body, st)


def run_once(family, image, command, env=()):
    td = ecs.register_task_definition(family=f"{CLUSTER}-{family}", requiresCompatibilities=["FARGATE"], networkMode="awsvpc", cpu="256", memory="512", executionRoleArn=role,
                                      containerDefinitions=[{"name": "c", "image": image, "essential": True, "entryPoint": ["sh", "-c"], "command": [command], "environment": [{"name": k, "value": v} for k, v in env],
                                                             "logConfiguration": {"logDriver": "awslogs", "options": {"awslogs-group": LOG_GROUP, "awslogs-region": "ap-northeast-1", "awslogs-stream-prefix": family}}}])
    task = ecs.run_task(cluster=CLUSTER, taskDefinition=td["taskDefinition"]["taskDefinitionArn"], launchType="FARGATE", networkConfiguration=netconf)["tasks"][0]["taskArn"]

    def stopped():
        t = ecs.describe_tasks(cluster=CLUSTER, tasks=[task])["tasks"][0]
        return t if t["lastStatus"] == "STOPPED" else None

    t, _ = wait_until(stopped, 90)
    time.sleep(3)
    out = [e["message"] for e in logs.filter_log_events(logGroupName=LOG_GROUP, logStreamNamePrefix=family)["events"]]
    return t, out


with item("taskからRDS"):
    db = f"ecsdb{RUN}"
    rds.create_db_instance(DBInstanceIdentifier=db, Engine="postgres", DBInstanceClass="db.t4g.micro", AllocatedStorage=20, MasterUsername="gwadmin", MasterUserPassword=DB_PW)
    rds.get_waiter("db_instance_available").wait(DBInstanceIdentifier=db)
    ep = rds.describe_db_instances(DBInstanceIdentifier=db)["DBInstances"][0]["Endpoint"]
    info("RDSのendpoint", ep)
    cmd = "sleep 5; for h in $HOSTS; do r=$(psql -h $h -p $PORT -U gwadmin -d postgres -Atc 'select 1' 2>&1 | head -n1); echo \"RDS $h $r\"; done"
    t, out = run_once("psql", PG_IMAGE, cmd, [("PGPASSWORD", DB_PW), ("PGCONNECT_TIMEOUT", "5"), ("PORT", str(ep["Port"])), ("HOSTS", f"{ep['Address']} gwspike-floci localhost")])
    for h, label in ((ep["Address"], "返るendpointのaddress"), ("gwspike-floci", "Flociのコンテナ名"), ("localhost", "localhost")):
        line = next((m for m in out if m.startswith(f"RDS {h} ")), "出力なし")
        (info if h == "localhost" else lambda n, v: check(n, v.endswith(" 1"), v))(f"taskからRDSへ({label})", line)
    rds.delete_db_instance(DBInstanceIdentifier=db, SkipFinalSnapshot=True)


def docker(*args, **kw):
    return subprocess.run(["docker", *args], capture_output=True, text=True, **kw)


with item("localでbuildしたimage"):
    dockerfile = f"FROM {NGINX}\nLABEL gwspike=1\nRUN echo built-locally > /local.txt\n"
    aws_name = "000000000000.dkr.ecr.ap-northeast-1.amazonaws.com/gwspike-local:1"
    r = docker("build", "-q", "-t", "gwspike/local:1", "-t", aws_name, "-", input=dockerfile)
    assert r.returncode == 0, r.stderr
    for family, image, label in (("local", "gwspike/local:1", "任意の名前"), ("local-ecr", aws_name, "ECR形式の名前")):
        t, out = run_once(family, image, "cat /local.txt")
        check(f"localでbuildしたimageをpushせずに実行({label})", "built-locally" in out, f"{out} {t.get('stoppedReason')}")

with item("task のport公開"):
    r = docker("ps", "--filter", "label=io.floci.service=ecs", "--filter", "label=floci_namespace=gwspike", "--format", "{{.Names}}=[{{.Ports}}]")
    check("ECSの子コンテナのport公開は127.0.0.1かなし", "0.0.0.0" not in r.stdout and "[::]" not in r.stdout, r.stdout)
    info("Docker network", docker("network", "ls", "--format", "{{.Name}}").stdout)
    stats = docker("stats", "--no-stream", "--format", "{{.Name}}={{.MemUsage}}").stdout
    info("メモリー_ECS_2service+ALB", stats)

with item("片付け"):
    for svc in ("a", "b"):
        ecs.update_service(cluster=CLUSTER, service=svc, desiredCount=0)
        ecs.delete_service(cluster=CLUSTER, service=svc, force=True)
    elb.delete_load_balancer(LoadBalancerArn=lb["LoadBalancerArn"])
    time.sleep(3)
    for tg in tgs.values():
        elb.delete_target_group(TargetGroupArn=tg)
    time.sleep(10)
    info("削除後に残るECSコンテナ", docker("ps", "-a", "--filter", "label=io.floci.service=ecs", "--filter", "label=floci_namespace=gwspike", "--format", "{{.Names}} {{.Status}}").stdout or "なし")
    docker("rmi", "gwspike/local:1", "000000000000.dkr.ecr.ap-northeast-1.amazonaws.com/gwspike-local:1")
