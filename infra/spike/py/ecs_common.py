"""1 回だけ実行する Fargate task の共通処理。"""

from common import RUN, client, wait_until

ecs, ec2, logs = client("ecs"), client("ec2"), client("logs")


def setup(name):
    """cluster と log group を作り、(cluster, log group, network設定) を返す。"""
    cluster, group = f"{name}-{RUN}", f"/spike/{name}-{RUN}"
    ecs.create_cluster(clusterName=cluster)
    logs.create_log_group(logGroupName=group)
    vpc = ec2.describe_vpcs(Filters=[{"Name": "is-default", "Values": ["true"]}])["Vpcs"][0]["VpcId"]
    subnets = [s["SubnetId"] for s in ec2.describe_subnets(Filters=[{"Name": "vpc-id", "Values": [vpc]}])["Subnets"]][:2]
    return cluster, group, {"awsvpcConfiguration": {"subnets": subnets}}


def run_once(env_of, family, image, command, env=(), **taskdef):
    """task を終了まで実行し、(task, log の行) を返す。"""
    cluster, group, netconf = env_of
    td = ecs.register_task_definition(
        family=f"{cluster}-{family}", requiresCompatibilities=["FARGATE"], networkMode="awsvpc", cpu="256", memory="512",
        containerDefinitions=[{"name": "c", "image": image, "essential": True, "entryPoint": ["sh", "-c"], "command": [command],
                               "environment": [{"name": k, "value": v} for k, v in env],
                               "logConfiguration": {"logDriver": "awslogs", "options": {"awslogs-group": group, "awslogs-region": "ap-northeast-1", "awslogs-stream-prefix": family}}}],
        **taskdef)["taskDefinition"]["taskDefinitionArn"]
    task = ecs.run_task(cluster=cluster, taskDefinition=td, launchType="FARGATE", networkConfiguration=netconf)["tasks"][0]["taskArn"]

    def stopped():
        t = ecs.describe_tasks(cluster=cluster, tasks=[task])["tasks"][0]
        return t if t["lastStatus"] == "STOPPED" else None

    t, _ = wait_until(stopped, 180)
    wait_until(lambda: logs.filter_log_events(logGroupName=group, logStreamNamePrefix=family)["events"], 30)
    return t, [e["message"] for e in logs.filter_log_events(logGroupName=group, logStreamNamePrefix=family)["events"]]
