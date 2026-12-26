"""CloudWatch Logs / metrics / alarm と EventBridge Scheduler の検証。"""

import datetime
import json
import time

from common import RUN, check, client, info, item, wait_until

logs, cw, sch, sqs, ecs, iam = client("logs"), client("cloudwatch"), client("scheduler"), client("sqs"), client("ecs"), client("iam")
now_ms = lambda: int(time.time() * 1000)  # noqa: E731

with item("Logs"):
    g = f"/spike/obs-{RUN}"
    logs.create_log_group(logGroupName=g)
    logs.create_log_stream(logGroupName=g, logStreamName="s")
    t = now_ms()
    events = [{"timestamp": t + i, "message": json.dumps({"tenant": "a" if i % 2 else "b", "level": "ERROR" if i == 3 else "INFO", "n": i})} for i in range(6)]
    logs.put_log_events(logGroupName=g, logStreamName="s", logEvents=events)
    check("Logsのputとget", len(logs.get_log_events(logGroupName=g, logStreamName="s", startFromHead=True)["events"]) == 6, 6)
    r = logs.filter_log_events(logGroupName=g, filterPattern='{ $.tenant = "a" && $.level = "ERROR" }')["events"]
    check("filter-log-events(JSON pattern)", [json.loads(e["message"])["n"] for e in r] == [3], [e["message"] for e in r])
    q = logs.start_query(logGroupName=g, startTime=int(time.time()) - 600, endTime=int(time.time()) + 60, queryString='fields @message | filter tenant = "a" | stats count(*) as c by level')["queryId"]
    res, _ = wait_until(lambda: (x := logs.get_query_results(queryId=q))["status"] != "Running" and x, 20)
    rows = sorted((tuple((f["field"], f["value"]) for f in row) for row in res["results"]), key=str)
    check("Logs Insights(filterとstats)", res["status"] == "Complete" and sorted(dict(r).get("c") for r in rows) == ["1", "2"], f"{res['status']} {rows}")
    logs.put_retention_policy(logGroupName=g, retentionInDays=7)
    v = logs.describe_log_groups(logGroupNamePrefix=g)["logGroups"][0].get("retentionInDays")
    check("retentionの設定", v == 7, v)

with item("metricsとalarm"):
    ns = f"Spike{RUN}"
    q = sqs.create_queue(QueueName=f"alarm-{RUN}")["QueueUrl"]
    cw.put_metric_alarm(AlarmName=ns, Namespace=ns, MetricName="errors", Statistic="Sum", Period=60, EvaluationPeriods=1, Threshold=1, ComparisonOperator="GreaterThanOrEqualToThreshold", TreatMissingData="notBreaching")
    state = lambda: cw.describe_alarms(AlarmNames=[ns])["MetricAlarms"][0]["StateValue"]  # noqa: E731
    info("alarm作成直後の状態", state())
    cw.put_metric_data(Namespace=ns, MetricData=[{"MetricName": "errors", "Value": 5, "Unit": "Count"}])
    d = cw.get_metric_statistics(Namespace=ns, MetricName="errors", StartTime=datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5), EndTime=datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=2), Period=60, Statistics=["Sum"])["Datapoints"]
    check("metricの登録と取得", bool(d) and d[0]["Sum"] == 5, d and d[0]["Sum"])
    _, sec = wait_until(lambda: state() == "ALARM", 180, 5)
    check("alarmがALARMに変わる", True, f"{sec}s")
    _, sec = wait_until(lambda: state() == "OK", 240, 5)
    check("alarmがOKに戻る", True, f"{sec}s")

with item("Scheduler"):
    q = sqs.create_queue(QueueName=f"sch-{RUN}")["QueueUrl"]
    arn = sqs.get_queue_attributes(QueueUrl=q, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
    role = iam.create_role(RoleName=f"sch-{RUN}", AssumeRolePolicyDocument='{"Version":"2012-10-17","Statement":[]}')["Role"]["Arn"]
    off = {"Mode": "OFF"}
    jst = datetime.timezone(datetime.timedelta(hours=9))

    def make(name, expr, target, **kw):
        sch.create_schedule(Name=f"{name}-{RUN}", ScheduleExpression=expr, FlexibleTimeWindow=off, Target=target, **kw)

    def receive(timeout):
        def f():
            msgs = sqs.receive_message(QueueUrl=q, WaitTimeSeconds=5, MaxNumberOfMessages=10).get("Messages", [])
            for m in msgs:
                sqs.delete_message(QueueUrl=q, ReceiptHandle=m["ReceiptHandle"])
            return [m["Body"] for m in msgs]
        return wait_until(f, timeout, 1)

    at = datetime.datetime.now(jst) + datetime.timedelta(seconds=20)
    make("at", f"at({at:%Y-%m-%dT%H:%M:%S})", {"Arn": arn, "RoleArn": role, "Input": "at-jst"}, ScheduleExpressionTimezone="Asia/Tokyo", ActionAfterCompletion="DELETE")
    body, sec = receive(90)
    check("at(Asia/Tokyo)でSQSに届く", body == ["at-jst"] and 10 <= sec <= 45, f"{sec}s後(指定は20s後) {body}")
    make("rate", "rate(1 minute)", {"Arn": arn, "RoleArn": role, "Input": "rate"})
    body, sec = receive(150)
    check("rate(1 minute)でSQSに届く", "rate" in body, f"{sec}s {body}")
    sch.delete_schedule(Name=f"rate-{RUN}")
    sqs.purge_queue(QueueUrl=q)
    n = datetime.datetime.now(jst) + datetime.timedelta(minutes=1)
    make("cron", f"cron({n.minute} {n.hour} * * ? *)", {"Arn": arn, "RoleArn": role, "Input": "cron-jst"}, ScheduleExpressionTimezone="Asia/Tokyo")
    g = sch.get_schedule(Name=f"cron-{RUN}")
    info("cronの登録内容", f"{g['ScheduleExpression']} {g.get('ScheduleExpressionTimezone')}")
    body, sec = receive(120)
    check("Asia/Tokyoのcronが日本時間で発火する", "cron-jst" in body, f"{sec}s {body}")
    sch.delete_schedule(Name=f"cron-{RUN}")

with item("Scheduler_ECS RunTask"):
    ec2 = client("ec2")
    subnet = ec2.describe_subnets()["Subnets"][0]["SubnetId"]
    cluster = ecs.create_cluster(clusterName=f"sch-{RUN}")["cluster"]["clusterArn"]
    td = ecs.register_task_definition(family=f"sch-{RUN}", requiresCompatibilities=["FARGATE"], networkMode="awsvpc", cpu="256", memory="512",
                                      containerDefinitions=[{"name": "c", "image": "nginx:1.29.4-alpine", "entryPoint": ["sleep"], "command": ["5"]}])["taskDefinition"]["taskDefinitionArn"]
    at = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=15)
    sch.create_schedule(Name=f"ecs-{RUN}", ScheduleExpression=f"at({at:%Y-%m-%dT%H:%M:%S})", FlexibleTimeWindow={"Mode": "OFF"}, ActionAfterCompletion="DELETE",
                        Target={"Arn": cluster, "RoleArn": role, "EcsParameters": {"TaskDefinitionArn": td, "LaunchType": "FARGATE", "NetworkConfiguration": {"awsvpcConfiguration": {"Subnets": [subnet]}}}})
    tasks, sec = wait_until(lambda: ecs.list_tasks(cluster=cluster, desiredStatus="RUNNING")["taskArns"] + ecs.list_tasks(cluster=cluster, desiredStatus="STOPPED")["taskArns"], 90, 2)
    check("SchedulerからECS RunTask", True, f"{sec}s tasks={len(tasks)}")
    time.sleep(10)
