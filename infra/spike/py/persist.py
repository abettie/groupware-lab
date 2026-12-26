"""全サービスの永続化とメモリー。引数: create / verify ラベル / last-write / verify-last ラベル。"""

import json
import os
import subprocess
import sys
import time

import redis

from common import check, client, http, info, item, wait_until

STATE = f"{os.environ['SPIKE_WORK']}/persist.json"
PW, DB_PW = os.environ["USER_PW"], os.environ["DB_PW"]
PG_IMAGE, NGINX = os.environ["PG_IMAGE"], os.environ["NGINX_IMAGE"]
s3, sqs, cog = client("s3"), client("sqs"), client("cognito-idp")
sm, ssm, kms, logs = client("secretsmanager"), client("ssm"), client("kms"), client("logs")
sch, rds, ecs = client("scheduler"), client("rds"), client("ecs")
elb, ec2, ses, ec = client("elbv2"), client("ec2"), client("ses"), client("elasticache")


def docker(*args, **kw):
    return subprocess.run(["docker", *args], capture_output=True, text=True, timeout=60, **kw).stdout.strip()


def memory(label):
    time.sleep(15)
    info(f"メモリー_{label}", docker("stats", "--no-stream", "--format", "{{.Name}}={{.MemUsage}};"))
    free = subprocess.run(["free", "-m"], capture_output=True, text=True).stdout.split("\n")
    info(f"free-m_{label}", free[1])


def psql(port, sql):
    return docker("run", "--rm", "--label", "gwspike=1", "--network", "host", "-e", f"PGPASSWORD={DB_PW}", "-e", "PGCONNECT_TIMEOUT=5", PG_IMAGE, "psql", "-h", "127.0.0.1", "-p", str(port), "-U", "gwadmin", "-d", "postgres", "-Atc", sql)


def create():
    st = {}
    memory("1_待機")
    rds.create_db_instance(DBInstanceIdentifier="persist", Engine="postgres", DBInstanceClass="db.t4g.micro", AllocatedStorage=20, MasterUsername="gwadmin", MasterUserPassword=DB_PW)
    rds.get_waiter("db_instance_available").wait(DBInstanceIdentifier="persist")
    st["db_port"] = rds.describe_db_instances(DBInstanceIdentifier="persist")["DBInstances"][0]["Endpoint"]["Port"]
    wait_until(lambda: psql(st["db_port"], "select 1") == "1", 60)
    psql(st["db_port"], "create table p(v text); insert into p values ('persisted')")
    memory("2_RDS1台")

    vpc = ec2.describe_vpcs(Filters=[{"Name": "is-default", "Values": ["true"]}])["Vpcs"][0]["VpcId"]
    subnets = [s["SubnetId"] for s in ec2.describe_subnets(Filters=[{"Name": "vpc-id", "Values": [vpc]}])["Subnets"]][:2]
    lb = elb.create_load_balancer(Name="persist", Subnets=subnets)["LoadBalancers"][0]
    tg = elb.create_target_group(Name="persist", Protocol="HTTP", Port=80, VpcId=vpc, TargetType="ip", HealthCheckIntervalSeconds=5, HealthyThresholdCount=2)["TargetGroups"][0]["TargetGroupArn"]
    elb.create_listener(LoadBalancerArn=lb["LoadBalancerArn"], Protocol="HTTP", Port=8080, DefaultActions=[{"Type": "forward", "TargetGroupArn": tg}])
    ecs.create_cluster(clusterName="persist")
    td = ecs.register_task_definition(family="persist", requiresCompatibilities=["FARGATE"], networkMode="awsvpc", cpu="256", memory="512", containerDefinitions=[{"name": "web", "image": NGINX, "portMappings": [{"containerPort": 80}]}])["taskDefinition"]["taskDefinitionArn"]
    ecs.create_service(cluster="persist", serviceName="web", taskDefinition=td, desiredCount=1, launchType="FARGATE", networkConfiguration={"awsvpcConfiguration": {"subnets": subnets}}, loadBalancers=[{"targetGroupArn": tg, "containerName": "web", "containerPort": 80}])
    wait_until(lambda: http("http://127.0.0.1:8080/")[0] == 200, 90)
    st["tg"] = tg
    memory("3_RDS+ECS1task+ALB")

    ec.create_replication_group(ReplicationGroupId="persist", ReplicationGroupDescription="p", Engine="valkey")
    ec.get_waiter("replication_group_available").wait(ReplicationGroupId="persist")
    st["cache_port"] = ec.describe_replication_groups(ReplicationGroupId="persist")["ReplicationGroups"][0]["NodeGroups"][0]["PrimaryEndpoint"]["Port"]
    redis.Redis("127.0.0.1", st["cache_port"], socket_timeout=5).set("k", "persisted")
    memory("4_RDS+ECS+ALB+ElastiCache")

    s3.create_bucket(Bucket="persist-bucket", CreateBucketConfiguration={"LocationConstraint": "ap-northeast-1"})
    s3.put_object(Bucket="persist-bucket", Key="o", Body=b"persisted")
    st["queue"] = sqs.create_queue(QueueName="persist")["QueueUrl"]
    sqs.send_message(QueueUrl=st["queue"], MessageBody="persisted")
    st["pool"] = cog.create_user_pool(PoolName="persist")["UserPool"]["Id"]
    st["client"] = cog.create_user_pool_client(UserPoolId=st["pool"], ClientName="c", ExplicitAuthFlows=["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"])["UserPoolClient"]["ClientId"]
    cog.admin_create_user(UserPoolId=st["pool"], Username="u", MessageAction="SUPPRESS")
    cog.admin_set_user_password(UserPoolId=st["pool"], Username="u", Password=PW, Permanent=True)
    st["refresh"] = login(st)["RefreshToken"]
    st["jwks"] = http(f"{os.environ['AWS_ENDPOINT_URL']}/{st['pool']}/.well-known/jwks.json")[1].decode()
    sm.create_secret(Name="persist", SecretString="persisted")
    ssm.put_parameter(Name="/persist", Value="persisted", Type="SecureString")
    key = kms.create_key()["KeyMetadata"]["KeyId"]
    st["cipher"] = kms.encrypt(KeyId=key, Plaintext=b"persisted")["CiphertextBlob"].hex()
    logs.create_log_group(logGroupName="/persist")
    logs.create_log_stream(logGroupName="/persist", logStreamName="s")
    logs.put_log_events(logGroupName="/persist", logStreamName="s", logEvents=[{"timestamp": int(time.time() * 1000), "message": "persisted"}])
    sch.create_schedule(Name="persist", ScheduleExpression="rate(1 minute)", FlexibleTimeWindow={"Mode": "OFF"}, Target={"Arn": sqs.get_queue_attributes(QueueUrl=sqs.create_queue(QueueName="persist-sch")["QueueUrl"], AttributeNames=["QueueArn"])["Attributes"]["QueueArn"], "RoleArn": "arn:aws:iam::000000000000:role/x", "Input": "tick"})
    ses.verify_email_identity(EmailAddress="noreply@example.com")
    ses.send_email(Source="noreply@example.com", Destination={"ToAddresses": ["a@example.net"]}, Message={"Subject": {"Data": "persisted"}, "Body": {"Text": {"Data": "x"}}})
    json.dump(st, open(STATE, "w"))
    info("作成完了", "全資源")


def login(st):
    return cog.initiate_auth(ClientId=st["client"], AuthFlow="USER_PASSWORD_AUTH", AuthParameters={"USERNAME": "u", "PASSWORD": PW})["AuthenticationResult"]


def verify(label):
    st = json.load(open(STATE))

    def v(name, fn):
        with item(f"{label}_{name}"):
            ok, detail = fn()
            check(f"{label}_{name}", ok, detail)

    def eq(value, want="persisted"):
        return value == want, value

    v("S3 object", lambda: eq(s3.get_object(Bucket="persist-bucket", Key="o")["Body"].read().decode()))
    v("SQS message", lambda: eq([m["Body"] for m in sqs.receive_message(QueueUrl=st["queue"], VisibilityTimeout=0, WaitTimeSeconds=2).get("Messages", [])], ["persisted"]))
    v("Cognito login", lambda: ("IdToken" in login(st), "password認証"))
    v("Cognito 発行済みrefresh token", lambda: ("AccessToken" in cog.initiate_auth(ClientId=st["client"], AuthFlow="REFRESH_TOKEN_AUTH", AuthParameters={"REFRESH_TOKEN": st["refresh"]})["AuthenticationResult"], "再発行"))
    v("Cognito JWKSが同じ鍵", lambda: (json.loads(http(f"{os.environ['AWS_ENDPOINT_URL']}/{st['pool']}/.well-known/jwks.json")[1]) == json.loads(st["jwks"]), "n の比較"))
    v("Secrets", lambda: eq(sm.get_secret_value(SecretId="persist")["SecretString"]))
    v("SSM SecureString", lambda: eq(ssm.get_parameter(Name="/persist", WithDecryption=True)["Parameter"]["Value"]))
    v("KMS 以前の暗号文の復号", lambda: eq(kms.decrypt(CiphertextBlob=bytes.fromhex(st["cipher"]))["Plaintext"].decode()))
    v("Logs", lambda: eq([e["message"] for e in logs.get_log_events(logGroupName="/persist", logStreamName="s", startFromHead=True)["events"]], ["persisted"]))
    v("Scheduler定義", lambda: eq(sch.get_schedule(Name="persist")["ScheduleExpression"], "rate(1 minute)"))

    def fires():
        q = sqs.get_queue_url(QueueName="persist-sch")["QueueUrl"]
        sqs.purge_queue(QueueUrl=q)
        got, sec = wait_until(lambda: sqs.receive_message(QueueUrl=q, WaitTimeSeconds=5).get("Messages"), 90, 1)
        return True, f"{sec}s後に受信"

    v("Schedulerの再発火", fires)

    def db():
        _, sec = wait_until(lambda: psql(st["db_port"], "select v from p") == "persisted", 60)
        return True, f"port {st['db_port']} {sec}s"

    v("RDS", db)

    def svc():
        _, sec = wait_until(lambda: http("http://127.0.0.1:8080/")[0] == 200, 90)
        s = ecs.describe_services(cluster="persist", services=["web"])["services"][0]
        return True, f"ALB経由200まで{sec}s running={s['runningCount']} desired={s['desiredCount']}"

    v("ECS serviceとALB", svc)
    v("ElastiCache(データ)", lambda: eq((redis.Redis("127.0.0.1", st["cache_port"], socket_timeout=5).get("k") or b"").decode()))
    v("SES mailbox", lambda: eq([m.get("Subject") for m in json.loads(http(f"{os.environ['AWS_ENDPOINT_URL']}/_aws/ses")[1])["messages"]], ["persisted"]))
    info(f"{label}_子コンテナ", docker("ps", "-a", "--filter", "label=floci_namespace=gwspike", "--format", "{{.Names}}({{.State}});"))


LAST = "last-" + os.environ.get("LAST_SUFFIX", "hybrid")


def last_write():
    s3.put_object(Bucket="persist-bucket", Key=LAST, Body=b"last")
    q = sqs.create_queue(QueueName=f"persist-{LAST}")["QueueUrl"]
    sqs.send_message(QueueUrl=q, MessageBody="last")
    sm.create_secret(Name=f"persist-{LAST}", SecretString="last")
    ssm.put_parameter(Name=f"/persist-{LAST}", Value="last", Type="String")


def verify_last(label):
    for name, fn in (("S3", lambda: s3.get_object(Bucket="persist-bucket", Key=LAST)["Body"].read() == b"last"),
                     ("SQS", lambda: bool(sqs.receive_message(QueueUrl=sqs.get_queue_url(QueueName=f"persist-{LAST}")["QueueUrl"], WaitTimeSeconds=2).get("Messages"))),
                     ("Secrets", lambda: sm.get_secret_value(SecretId=f"persist-{LAST}")["SecretString"] == "last"),
                     ("SSM", lambda: ssm.get_parameter(Name=f"/persist-{LAST}")["Parameter"]["Value"] == "last")):
        with item(f"{label}_直前の書き込み_{name}"):
            check(f"{label}_直前の書き込み_{name}", fn(), "残る")


cmd = sys.argv[1]
if cmd == "create":
    create()
elif cmd == "verify":
    verify(sys.argv[2])
elif cmd == "last-write":
    last_write()
else:
    verify_last(sys.argv[2])
